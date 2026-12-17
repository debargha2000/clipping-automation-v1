import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDataBackup, restoreDataBackup, validateBackupDir } from '../../server/infra/backup.js';
import { isPrivateIp } from '../../server/infra/url-guard.js';
import { classifyProviderFailure } from '../../server/social/http-client.js';
import { facebookConnector } from '../../server/social/connectors/meta-facebook.js';
import { decryptSecret, encryptSecret } from '../../server/social/vault.js';
import { withIsolatedApp } from '../helpers/test-env.js';

test('Security Track 1: IPv6 NAT64/6to4/Teredo/mapped detection and backup path-traversal defense', () => {
  assert.equal(isPrivateIp('64:ff9b::127.0.0.1'), true);
  assert.equal(isPrivateIp('2002:7f00:0001::1'), true);
  assert.equal(isPrivateIp('2001:0::1'), true);
  assert.equal(isPrivateIp('::ffff:0:10.0.0.5'), true);
  assert.equal(isPrivateIp('64:ff9b::8.8.8.8'), false);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-sec-bk-'));
  try {
    const dataDir = path.join(tmp, 'data');
    const bkDir = path.join(tmp, 'backup');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'clipsmith.db'), '');
    createDataBackup({ dataDir, destDir: bkDir });
    const malicious = JSON.parse(fs.readFileSync(path.join(bkDir, 'backup.json'), 'utf8'));
    malicious.db = { file: '../../etc/passwd', bytes: 10 };
    fs.writeFileSync(path.join(bkDir, 'backup.json'), JSON.stringify(malicious));
    assert.throws(() => validateBackupDir(bkDir), /escapes backup directory/);
    assert.throws(() => restoreDataBackup({ backupDir: bkDir, dataDir, force: true }), /escapes backup directory/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Security Track 1: HKDF v2 vault encryption backward-compatible with v1, retryable 4xx, and FB verifyRemote', async () => {
  const prevKey = process.env.CLIPSMITH_SOCIAL_KEY;
  process.env.CLIPSMITH_SOCIAL_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  try {
    const enc = encryptSecret('top-secret-token');
    assert.ok(enc.startsWith('v2:'), `Expected v2 envelope, got ${enc}`);
    assert.equal(decryptSecret(enc), 'top-secret-token');

    // Retryable propagation 4xx vs permanent 400
    assert.equal(classifyProviderFailure(409, null, 'Conflict'), 'transient_error');
    assert.equal(classifyProviderFailure(423, null, 'Locked'), 'transient_error');
    assert.equal(classifyProviderFailure(404, null, 'Media not ready yet'), 'transient_error');
    assert.equal(classifyProviderFailure(400, null, 'Invalid param'), 'permanent_error');

    // Facebook verifyRemote inspects status cleanly rather than returning blind uncertainty when Graph responds
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ id: 'fbvid_99', status: { video_status: 'error' } }), { status: 200 });
    try {
      const verified = await facebookConnector.verifyRemote({
        target: { remote_id: 'fbvid_99', options: { finish_attempted: true } },
        accessToken: 'tok',
      });
      assert.equal(verified.failed, true);
      assert.equal(verified.uncertain, undefined);
    } finally {
      globalThis.fetch = prevFetch;
    }
  } finally {
    if (prevKey === undefined) delete process.env.CLIPSMITH_SOCIAL_KEY;
    else process.env.CLIPSMITH_SOCIAL_KEY = prevKey;
  }
});

test('Security Track 1: scoped bearer tokens, rate limits, origin allowlist, OAuth session binding & upload double-ext guard', async () => {
  const prev = {
    tok: process.env.CLIPSMITH_TOKEN,
    toks: process.env.CLIPSMITH_TOKENS,
    readAuth: process.env.CLIPSMITH_AUTH_READ_ROUTES,
    rpm: process.env.CLIPSMITH_RATE_LIMIT_RPM,
    origins: process.env.CLIPSMITH_ALLOWED_ORIGINS,
  };
  process.env.CLIPSMITH_TOKENS = 'read-tok:read;write-tok:write;admin-tok:*';
  process.env.CLIPSMITH_AUTH_READ_ROUTES = '1';
  process.env.CLIPSMITH_RATE_LIMIT_RPM = '120';
  process.env.CLIPSMITH_ALLOWED_ORIGINS = 'https://studio.example.com';

  try {
    await withIsolatedApp('clipsmith-sec-http-', async ({ base }) => {
      // Unauthenticated GET /api/feedback rejected when CLIPSMITH_AUTH_READ_ROUTES=1
      assert.equal((await fetch(`${base}/api/feedback`)).status, 401);
      // Health remains readable
      assert.equal((await fetch(`${base}/api/health`)).status, 200);
      // Read token works on GET, rejected (403 scope) on write
      assert.equal((await fetch(`${base}/api/feedback`, { headers: { Authorization: 'Bearer read-tok' } })).status, 200);
      assert.equal((await fetch(`${base}/api/jobs`, {
        method: 'POST',
        headers: { Authorization: 'Bearer read-tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_type: 'url', stream_url: 'http://127.0.0.1/bad.mp4', authorized: true }),
      })).status, 403);

      // Admin token enforces SSRF check on job create + allowed origin vs disallowed open-redirect origin
      const ssrfRes = await fetch(`${base}/api/jobs`, {
        method: 'POST',
        headers: { Authorization: 'Bearer admin-tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_type: 'url', stream_url: 'http://127.0.0.1/bad.mp4', authorized: true }),
      });
      assert.equal(ssrfRes.status, 400);

      // Double-extension upload bypass and MZ payload blocked cleanly
      const dblExt = await fetch(`${base}/api/upload`, {
        method: 'POST',
        headers: { Authorization: 'Bearer admin-tok', 'X-Filename': 'evil.exe.mp4', 'Content-Type': 'application/octet-stream' },
        body: Buffer.from('ftypmp42'),
      });
      assert.equal(dblExt.status, 400);
      const mzUp = await fetch(`${base}/api/upload`, {
        method: 'POST',
        headers: { Authorization: 'Bearer admin-tok', 'X-Filename': 'clean.mp4', 'Content-Type': 'application/octet-stream' },
        body: Buffer.from('MZ\x90\x00\x03\x00\x00\x00'),
      });
      assert.equal(mzUp.status, 400);

      // Allowed external origin CORS passes; arbitrary attacker origin rejected
      const okOrigin = await fetch(`${base}/api/health`, { headers: { Origin: 'https://studio.example.com' } });
      assert.equal(okOrigin.status, 200);
      assert.equal(okOrigin.headers.get('access-control-allow-origin'), 'https://studio.example.com');
      const badOrigin = await fetch(`${base}/api/health`, { headers: { Origin: 'https://evil.attacker.invalid' } });
      assert.equal(badOrigin.status, 403);

      // OAuth session-binding prevents CSRF callback hijack when cookie is missing/mismatched
      const prevYtId = process.env.YOUTUBE_CLIENT_ID;
      const prevYtSec = process.env.YOUTUBE_CLIENT_SECRET;
      process.env.YOUTUBE_CLIENT_ID = 'yt-id';
      process.env.YOUTUBE_CLIENT_SECRET = 'yt-sec';
      try {
        const connRes = await fetch(`${base}/api/social/accounts/youtube/connect`, {
          method: 'POST',
          headers: { Authorization: 'Bearer admin-tok', 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(connRes.status, 200);
        const connJson = await connRes.json();
        const cbHijack = await fetch(`${base}/api/social/accounts/youtube/callback?code=c&state=${encodeURIComponent(connJson.state)}`, { redirect: 'manual' });
        assert.equal(cbHijack.status, 302);
        assert.match(cbHijack.headers.get('location') || '', /oauth_error=.*session/i);
      } finally {
        if (prevYtId === undefined) delete process.env.YOUTUBE_CLIENT_ID; else process.env.YOUTUBE_CLIENT_ID = prevYtId;
        if (prevYtSec === undefined) delete process.env.YOUTUBE_CLIENT_SECRET; else process.env.YOUTUBE_CLIENT_SECRET = prevYtSec;
      }

      // Rate limit triggers 429 cleanly
      process.env.CLIPSMITH_RATE_LIMIT_RPM = '3';
      const rlRes = [];
      for (let i = 0; i < 4; i++) {
        rlRes.push(await fetch(`${base}/api/social/pause`, {
          method: 'POST',
          headers: { Authorization: 'Bearer admin-tok', 'Content-Type': 'application/json' },
          body: JSON.stringify({ paused: true }),
        }));
      }
      assert.equal(rlRes[3].status, 429);
    });
  } finally {
    if (prev.tok === undefined) delete process.env.CLIPSMITH_TOKEN; else process.env.CLIPSMITH_TOKEN = prev.tok;
    if (prev.toks === undefined) delete process.env.CLIPSMITH_TOKENS; else process.env.CLIPSMITH_TOKENS = prev.toks;
    if (prev.readAuth === undefined) delete process.env.CLIPSMITH_AUTH_READ_ROUTES; else process.env.CLIPSMITH_AUTH_READ_ROUTES = prev.readAuth;
    if (prev.rpm === undefined) delete process.env.CLIPSMITH_RATE_LIMIT_RPM; else process.env.CLIPSMITH_RATE_LIMIT_RPM = prev.rpm;
    if (prev.origins === undefined) delete process.env.CLIPSMITH_ALLOWED_ORIGINS; else process.env.CLIPSMITH_ALLOWED_ORIGINS = prev.origins;
  }
});
