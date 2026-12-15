import crypto from 'node:crypto';
import { getConfig } from '../config.js';
import {
  consumeOAuthState,
  deleteSocialAccount,
  getSocialAccount,
  saveOAuthState,
  upsertSocialAccount,
} from '../db/repositories.js';
import {
  buildProviderAuthUrl,
  exchangeProviderAuthCode,
  revokeProviderToken,
} from './oauth-providers.js';
import { loadAccountTokens, storeAccountTokens } from './vault.js';

export const SUPPORTED_PLATFORMS = new Set(['youtube', 'instagram', 'facebook', 'tiktok']);

export function getPlatformCredentialStatus(cfg = getConfig().social) {
  return {
    youtube: Boolean(cfg.youtube.clientId && cfg.youtube.clientSecret),
    instagram: Boolean(cfg.meta.appId && cfg.meta.appSecret),
    facebook: Boolean(cfg.meta.appId && cfg.meta.appSecret),
    tiktok: Boolean(cfg.tiktok.clientKey && cfg.tiktok.clientSecret),
    s3Configured: Boolean(cfg.s3.endpoint && cfg.s3.bucket && cfg.s3.accessKeyId && cfg.s3.secretAccessKey && cfg.s3.publicBaseUrl),
  };
}

export function beginPlatformOAuth(db, { platform, apiOrigin = null, frontendOrigin = null }) {
  if (!SUPPORTED_PLATFORMS.has(platform)) {
    throw new Error(`Unsupported social platform "${platform}".`);
  }
  const cfg = getConfig().social;
  const resolvedApi = (apiOrigin || cfg.apiOrigin).replace(/\/+$/, '');
  const resolvedFrontend = (frontendOrigin || cfg.publicOrigin).replace(/\/+$/, '');
  const redirectUri = `${resolvedApi}/api/social/accounts/${platform}/callback`;
  const state = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

  const authUrl = buildProviderAuthUrl({ platform, redirectUri, state, codeChallenge, cfg });
  saveOAuthState(db, {
    state,
    platform,
    code_verifier: codeVerifier,
    redirect_uri: redirectUri,
    frontend_origin: resolvedFrontend,
    expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
  });
  return { authUrl, state, redirectUri };
}

export async function completePlatformOAuthCallback(db, { platform, code, state }) {
  if (!SUPPORTED_PLATFORMS.has(platform)) throw new Error(`Unsupported social platform "${platform}".`);
  if (!state || !code) throw new Error('OAuth callback missing code or state.');
  const savedState = consumeOAuthState(db, state, platform);
  if (!savedState) throw new Error('Invalid, already-used, or expired OAuth state token.');

  const cfg = getConfig().social;
  const discovered = await exchangeProviderAuthCode({
    platform,
    code,
    redirectUri: savedState.redirect_uri,
    codeVerifier: savedState.code_verifier,
    cfg,
  });

  const savedAccounts = [];
  for (const item of discovered) {
    const account = upsertSocialAccount(db, item);
    storeAccountTokens(db, account.id, {
      accessToken: item.accessToken,
      refreshToken: item.refreshToken || null,
      expiresAt: item.expiresAt || null,
      refreshExpiresAt: item.refreshExpiresAt || null,
      scopes: item.scopes || [],
    });
    savedAccounts.push(account);
  }
  return {
    accounts: savedAccounts,
    frontendOrigin: savedState.frontend_origin,
  };
}

export async function disconnectSocialAccount(db, accountId) {
  const account = getSocialAccount(db, accountId);
  if (!account) return false;
  const tokens = loadAccountTokens(db, accountId);
  await revokeProviderToken(account, tokens?.accessToken, getConfig().social);
  return deleteSocialAccount(db, accountId);
}
