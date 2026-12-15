import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getConfig } from '../config.js';
import { getEncryptedCredentials, saveEncryptedCredentials, updateSocialAccountStatus } from '../db/repos/social.js';

const IN_FLIGHT_REFRESH = new Map();

function decodeKeyMaterial(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, 'hex');
  try {
    const b = Buffer.from(s, 'base64');
    if (b.length === 32) return b;
  } catch {}
  throw new Error('CLIPSMITH_SOCIAL_KEY must be a 64-character hex string or base64-encoded 32-byte key.');
}

function defaultKeyFilePath(cfg) {
  if (cfg.social.keyFile) return path.resolve(cfg.social.keyFile);
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'ClipSmith', 'social-vault.key');
  }
  return path.join(os.homedir(), '.config', 'clipsmith', 'social-vault.key');
}

export function resolveVaultMasterKey() {
  const cfg = getConfig();
  const fromEnv = decodeKeyMaterial(cfg.social.masterKey);
  if (fromEnv) return fromEnv;

  const keyFile = defaultKeyFilePath(cfg);
  if (fs.existsSync(keyFile)) {
    return decodeKeyMaterial(fs.readFileSync(keyFile, 'utf8'));
  }
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, generated.toString('hex') + '\n', { encoding: 'utf8', mode: 0o600 });
  return generated;
}

export function encryptSecret(plaintext) {
  if (plaintext == null || plaintext === '') return null;
  const key = resolveVaultMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(envelope) {
  if (!envelope) return null;
  const parts = String(envelope).split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted credential envelope format.');
  }
  const key = resolveVaultMasterKey();
  const iv = Buffer.from(parts[1], 'hex');
  const tag = Buffer.from(parts[2], 'hex');
  const ciphertext = Buffer.from(parts[3], 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function redactSecretText(raw) {
  return String(raw || '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/OAuth\s+[A-Za-z0-9._~+/-]+=*/gi, 'OAuth [REDACTED]')
    .replace(/(access_token|refresh_token|client_secret|code_verifier|X-Amz-Signature|X-Amz-Security-Token|Signature)=([^&\s"']+)/gi, '$1=[REDACTED]')
    .replace(/(ya29\.[A-Za-z0-9_-]{10,}|EAAG[A-Za-z0-9_-]{10,}|IGAA[A-Za-z0-9_-]{10,}|act\.[A-Za-z0-9_.-]{10,})/g, '[TOKEN_REDACTED]');
}

export function storeAccountTokens(db, accountId, { accessToken, refreshToken = null, expiresAt = null, refreshExpiresAt = null, scopes = [] }) {
  return saveEncryptedCredentials(db, accountId, {
    access_token_enc: encryptSecret(accessToken),
    refresh_token_enc: refreshToken ? encryptSecret(refreshToken) : null,
    expires_at: expiresAt,
    refresh_expires_at: refreshExpiresAt,
    scopes,
  });
}

export function loadAccountTokens(db, accountId) {
  const row = getEncryptedCredentials(db, accountId);
  if (!row) return null;
  return {
    accessToken: decryptSecret(row.access_token_enc),
    refreshToken: decryptSecret(row.refresh_token_enc),
    expiresAt: row.expires_at || null,
    refreshExpiresAt: row.refresh_expires_at || null,
    scopes: row.scopes || [],
  };
}

/**
 * Returns a valid access token, deduplicating concurrent refresh calls per account
 * and marking the account `reauth_required` cleanly if refresh fails.
 */
export async function getValidAccessToken(db, account, refreshFn, { forceRefresh = false, skewMs = 120_000 } = {}) {
  const tokens = loadAccountTokens(db, account.id);
  if (!tokens?.accessToken) {
    updateSocialAccountStatus(db, account.id, { status: 'reauth_required', last_error: 'Missing stored credentials.' });
    throw new Error(`Account ${account.handle || account.id} requires OAuth reconnection.`);
  }
  const expMs = tokens.expiresAt ? Date.parse(tokens.expiresAt) : Infinity;
  const needsRefresh = forceRefresh || (Number.isFinite(expMs) && expMs - Date.now() <= skewMs);
  if (!needsRefresh) return tokens.accessToken;

  if (!tokens.refreshToken || typeof refreshFn !== 'function') {
    if (Number.isFinite(expMs) && expMs <= Date.now()) {
      updateSocialAccountStatus(db, account.id, { status: 'reauth_required', last_error: 'Access token expired cleanly; reconnect required.' });
      throw new Error(`Token expired for ${account.handle || account.id}. Reconnect account.`);
    }
    return tokens.accessToken;
  }

  if (IN_FLIGHT_REFRESH.has(account.id)) return IN_FLIGHT_REFRESH.get(account.id);
  const promise = (async () => {
    try {
      const next = await refreshFn(account, tokens.refreshToken);
      storeAccountTokens(db, account.id, {
        accessToken: next.accessToken,
        refreshToken: next.refreshToken || tokens.refreshToken,
        expiresAt: next.expiresAt || tokens.expiresAt,
        refreshExpiresAt: next.refreshExpiresAt || tokens.refreshExpiresAt,
        scopes: next.scopes || tokens.scopes,
      });
      if (account.status === 'reauth_required') {
        updateSocialAccountStatus(db, account.id, { status: 'active', last_error: null });
      }
      return next.accessToken;
    } catch (err) {
      const msg = redactSecretText(err?.message || 'Token refresh failed');
      updateSocialAccountStatus(db, account.id, { status: 'reauth_required', last_error: msg });
      throw new Error(msg);
    } finally {
      IN_FLIGHT_REFRESH.delete(account.id);
    }
  })();
  IN_FLIGHT_REFRESH.set(account.id, promise);
  return promise;
}
