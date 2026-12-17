import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase, upsertSocialAccount } from '../../server/db.js';
import { readSocialConfig } from '../../server/social/config.js';
import { beginPlatformOAuth, completePlatformOAuthCallback } from '../../server/social/oauth.js';
import { buildProviderAuthUrl } from '../../server/social/oauth-providers.js';
import {
  decryptSecret,
  encryptSecret,
  getValidAccessToken,
  loadAccountTokens,
  redactSecretText,
  storeAccountTokens,
} from '../../server/social/vault.js';

test('Meta OAuth dialog uses the configured Graph API version', () => {
  const defaults = readSocialConfig({});
  assert.equal(defaults.meta.graphVersion, 'v26.0');
  assert.equal(defaults.meta.graphBase, 'https://graph.facebook.com/v26.0');
  const authUrl = buildProviderAuthUrl({
    platform: 'facebook',
    redirectUri: 'http://127.0.0.1:3001/api/social/accounts/facebook/callback',
    state: 'state-test',
    codeChallenge: 'challenge-test',
    cfg: { meta: { appId: 'app-test', appSecret: 'secret-test', graphVersion: 'v26.0' } },
  });
  assert.equal(new URL(authUrl).pathname, '/v26.0/dialog/oauth');
});

test('Vault encrypts/decrypts via external key, redacts tokens, and deduplicates concurrent refreshes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-vault-'));
  const prevKey = process.env.CLIPSMITH_SOCIAL_KEY;
  const prevFile = process.env.CLIPSMITH_SOCIAL_KEY_FILE;
  delete process.env.CLIPSMITH_SOCIAL_KEY;
  const keyFile = path.join(tmpDir, 'keys', 'vault.key');
  process.env.CLIPSMITH_SOCIAL_KEY_FILE = keyFile;

  const db = createDatabase(':memory:');
  try {
    const enc = encryptSecret('ya29.super-secret-token-value-12345');
    assert.ok(enc.startsWith('v2:') && fs.existsSync(keyFile));
    assert.equal(decryptSecret(enc), 'ya29.super-secret-token-value-12345');

    // Tampering auth tag must throw cleanly
    const parts = enc.split(':');
    const badTag = parts[3].replace(/^./, c => (c === '0' ? '1' : '0'));
    assert.throws(() => decryptSecret([parts[0], parts[1], parts[2], badTag, parts[4]].join(':')));

    const redacted = redactSecretText('Authorization: Bearer secretTok99 & Signature=abcdef123 access_token=tokval1');
    assert.ok(!redacted.includes('secretTok99') && !redacted.includes('abcdef123') && !redacted.includes('tokval1'));

    const acct = upsertSocialAccount(db, { platform: 'youtube', external_id: 'UC_VAULT_1', handle: '@v1', display_name: 'Vault Ch' });
    storeAccountTokens(db, acct.id, {
      accessToken: 'expired-tok',
      refreshToken: 'rt-1',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });

    let refreshCount = 0;
    const tokens = await Promise.all(
      Array.from({ length: 5 }, () =>
        getValidAccessToken(db, acct, async () => {
          refreshCount++;
          await new Promise(r => setTimeout(r, 30));
          return { accessToken: 'fresh-tok', expiresAt: new Date(Date.now() + 3600_000).toISOString() };
        })
      )
    );
    assert.equal(refreshCount, 1, '5 concurrent refresh requests must deduplicate into 1 upstream token exchange');
    assert.deepEqual(tokens, ['fresh-tok', 'fresh-tok', 'fresh-tok', 'fresh-tok', 'fresh-tok']);
    assert.equal(loadAccountTokens(db, acct.id).accessToken, 'fresh-tok');

    // Refresh rejection flags account reauth_required without returning secret
    await assert.rejects(() =>
      getValidAccessToken(db, acct, async () => {
        throw new Error('invalid_grant for refresh_token=superSecretRT');
      }, { forceRefresh: true })
    );
    const updated = db.prepare('SELECT status, last_error FROM social_accounts WHERE id = ?').get(acct.id);
    assert.equal(updated.status, 'reauth_required');
    assert.ok(!updated.last_error.includes('superSecretRT'));
  } finally {
    db.close();
    if (prevKey === undefined) delete process.env.CLIPSMITH_SOCIAL_KEY; else process.env.CLIPSMITH_SOCIAL_KEY = prevKey;
    if (prevFile === undefined) delete process.env.CLIPSMITH_SOCIAL_KEY_FILE; else process.env.CLIPSMITH_SOCIAL_KEY_FILE = prevFile;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('OAuth PKCE flow discovers channels cleanly and rejects replayed or invalid CSRF states', async () => {
  const prevEnv = {
    YOUTUBE_CLIENT_ID: process.env.YOUTUBE_CLIENT_ID,
    YOUTUBE_CLIENT_SECRET: process.env.YOUTUBE_CLIENT_SECRET,
    YOUTUBE_TOKEN_URL: process.env.YOUTUBE_TOKEN_URL,
    YOUTUBE_API_BASE: process.env.YOUTUBE_API_BASE,
    CLIPSMITH_SOCIAL_KEY: process.env.CLIPSMITH_SOCIAL_KEY,
  };
  process.env.CLIPSMITH_SOCIAL_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  const mockSrv = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/token' && req.method === 'POST') {
      res.end(JSON.stringify({ access_token: 'yt-acc-1', refresh_token: 'yt-ref-1', expires_in: 3600, scope: 'https://www.googleapis.com/auth/youtube.upload' }));
      return;
    }
    if (req.url?.startsWith('/youtube/v3/channels')) {
      res.end(JSON.stringify({ items: [{ id: 'UC_MOCK_99', snippet: { title: 'Mock Clip Channel', customUrl: '@mockclip' } }] }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise(r => mockSrv.listen(0, '127.0.0.1', r));
  const mockUrl = `http://127.0.0.1:${mockSrv.address().port}`;
  const db = createDatabase(':memory:');

  try {
    process.env.YOUTUBE_CLIENT_ID = 'yt-client';
    process.env.YOUTUBE_CLIENT_SECRET = 'yt-secret';
    process.env.YOUTUBE_TOKEN_URL = `${mockUrl}/token`;
    process.env.YOUTUBE_API_BASE = mockUrl;

    const { authUrl, state } = beginPlatformOAuth(db, {
      platform: 'youtube',
      apiOrigin: 'http://127.0.0.1:3001',
      frontendOrigin: 'http://127.0.0.1:5173',
    });
    assert.ok(authUrl.includes('code_challenge=') && authUrl.includes(encodeURIComponent(state)));

    const done = await completePlatformOAuthCallback(db, { platform: 'youtube', code: 'auth-code-1', state });
    assert.equal(done.accounts.length, 1);
    assert.equal(done.accounts[0].external_id, 'UC_MOCK_99');

    // Reusing single-use CSRF state must fail cleanly
    await assert.rejects(() => completePlatformOAuthCallback(db, { platform: 'youtube', code: 'auth-code-1', state }), /expired|already-used|Invalid/i);
  } finally {
    db.close();
    await new Promise(r => mockSrv.close(r));
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
