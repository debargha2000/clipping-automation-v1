import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../server/app.js';
import { closeDb, getDb } from '../../server/db/connection.js';
import { applySocialSchema } from '../../server/db/social-schema.js';
import { createJobRecord, listJobs, replaceClips, upsertSocialAccount } from '../../server/db/repositories.js';
import { computeResourcePlan, getHostMemorySnapshot } from '../../server/pipeline/resources.js';
import { getConnector } from '../../server/social/connectors/index.js';
import { resolveSafePrivacy } from '../../server/social/templates.js';

function withTempEnv(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-t5-test-'));
  const prev = { ...process.env };
  process.env.CLIPSMITH_DATA_DIR = dir;
  return Promise.resolve().then(() => fn(dir)).finally(() => {
    closeDb();
    for (const k of Object.keys(process.env)) { if (!(k in prev)) delete process.env[k]; }
    Object.assign(process.env, prev);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('migrates legacy 4-platform SQLite CHECK constraints to all 8 platforms without data loss', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE jobs (id TEXT PRIMARY KEY);
    CREATE TABLE clips (id TEXT PRIMARY KEY);
    CREATE TABLE social_accounts (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL CHECK (platform IN ('youtube', 'instagram', 'facebook', 'tiktok')),
      external_id TEXT NOT NULL, parent_external_id TEXT, handle TEXT NOT NULL DEFAULT '',
      display_name TEXT NOT NULL DEFAULT '', scopes_json TEXT NOT NULL DEFAULT '[]',
      capabilities_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'active',
      last_error TEXT, last_used_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(platform, external_id)
    );
    CREATE TABLE publish_targets (
      id TEXT PRIMARY KEY, job_id TEXT NOT NULL, clip_id TEXT NOT NULL, account_id TEXT NOT NULL,
      platform TEXT NOT NULL CHECK (platform IN ('youtube', 'instagram', 'facebook', 'tiktok')),
      idempotency_key TEXT NOT NULL UNIQUE, priority_tier INTEGER NOT NULL DEFAULT 2,
      rendered_title TEXT NOT NULL DEFAULT '', rendered_caption TEXT NOT NULL DEFAULT '',
      caption_hash TEXT NOT NULL DEFAULT '', options_json TEXT NOT NULL DEFAULT '{}',
      public_object_key TEXT, public_media_url TEXT, status TEXT NOT NULL DEFAULT 'pending',
      scheduled_at TEXT, next_retry_at TEXT, published_at TEXT, remote_id TEXT, permalink TEXT,
      attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 5,
      last_error_code TEXT, last_error TEXT, locked_until TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      clip_revision_hash TEXT
    );
    INSERT INTO social_accounts VALUES ('a1', 'youtube', 'ext1', NULL, '@yt', 'YT', '[]', '{}', 'active', NULL, NULL, '2026-01-01', '2026-01-01');
  `);
  applySocialSchema(db);
  for (const plat of ['linkedin', 'threads', 'bluesky', 'x']) {
    const acct = upsertSocialAccount(db, {
      platform: plat, external_id: `ext_${plat}`, handle: `@${plat}`, display_name: plat, scopes: [], capabilities: {},
    });
    assert.equal(acct.platform, plat);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM social_accounts').get().c, 5);
  db.close();
});

test('LinkedIn, Threads, Bluesky, and X connectors publish, verify, and respect privacy locks', async () => {
  await withTempEnv(async dir => {
    const mp4 = path.join(dir, 'clip.mp4');
    fs.writeFileSync(mp4, Buffer.from('00000018667479706d703432', 'hex'));
    assert.equal(resolveSafePrivacy({ platform: 'linkedin', requestedPrivacy: 'PUBLIC', privacyLock: true, allowPublic: false }), 'CONNECTIONS');
    assert.throws(() => resolveSafePrivacy({ platform: 'x', requestedPrivacy: 'public', privacyLock: true, allowPublic: false }), /public-only/);

    const withMockFetch = async (handler, fn) => {
      const orig = globalThis.fetch;
      globalThis.fetch = handler;
      try { return await fn(); } finally { globalThis.fetch = orig; }
    };

    const li = await withMockFetch(async (url, init) => {
      if (String(url).includes('initializeUpload')) return new Response(JSON.stringify({ value: { video: 'urn:li:video:1', uploadInstructions: [{ uploadUrl: 'https://li.upload/put' }] } }), { status: 200 });
      if (String(url).includes('li.upload')) return new Response('', { status: 200, headers: { etag: '"e1"' } });
      if (String(url).includes('finalizeUpload')) return new Response('{}', { status: 200 });
      if (init?.method === 'POST' && String(url).includes('/rest/posts')) return new Response('', { status: 201, headers: { 'x-restli-id': 'urn:li:ugcPost:99' } });
      return new Response('{}', { status: 200 });
    }, () => getConnector('linkedin').uploadAndPublish({
      target: { rendered_title: 'LI Clip', rendered_caption: 'Caption', options: { privacy: 'CONNECTIONS' } },
      clipPath: mp4, account: { external_id: 'person1' }, accessToken: 'tok', persistOptions: () => {}, recordAttempt: () => {},
    }));
    assert.equal(li.remoteId, 'urn:li:ugcPost:99');

    const th = await withMockFetch(async url => {
      if (String(url).includes('/u1/threads?')) return new Response(JSON.stringify({ id: 'cid_1' }), { status: 200 });
      if (String(url).includes('fields=status')) return new Response(JSON.stringify({ status: 'FINISHED' }), { status: 200 });
      if (String(url).includes('threads_publish')) return new Response(JSON.stringify({ id: 'th_9' }), { status: 200 });
      return new Response(JSON.stringify({ permalink: 'https://www.threads.net/post/th_9' }), { status: 200 });
    }, () => getConnector('threads').uploadAndPublish({
      target: { rendered_title: 'T', rendered_caption: 'Cap', options: {} },
      account: { external_id: 'u1' }, accessToken: 'tok', stagedMediaUrl: 'https://cdn.example.com/a.mp4', persistOptions: () => {}, recordAttempt: () => {},
    }));
    assert.equal(th.remoteId, 'th_9');

    const bs = await withMockFetch(async url => {
      if (String(url).includes('uploadBlob')) return new Response(JSON.stringify({ blob: { $type: 'blob', ref: { $link: 'bafy1' } } }), { status: 200 });
      return new Response(JSON.stringify({ uri: 'at://did:plc:1/app.bsky.feed.post/abc' }), { status: 200 });
    }, () => getConnector('bluesky').uploadAndPublish({
      target: { rendered_title: 'B', rendered_caption: 'BS Cap' },
      clipPath: mp4, account: { external_id: 'did:plc:1', handle: 'me.bsky.social' }, accessToken: 'tok', persistOptions: () => {}, recordAttempt: () => {},
    }));
    assert.ok(bs.permalink.includes('bsky.app/profile/me.bsky.social/post/abc'));

    const xo = await withMockFetch(async (url, init) => {
      const bodyStr = String(init?.body || '');
      if (bodyStr.includes('INIT')) return new Response(JSON.stringify({ media_id_string: 'm1' }), { status: 200 });
      if (String(url).includes('/2/tweets')) return new Response(JSON.stringify({ data: { id: 'tw_1' } }), { status: 201 });
      return new Response('{}', { status: 200 });
    }, () => getConnector('x').uploadAndPublish({
      target: { rendered_title: 'X', rendered_caption: 'Tweet' },
      clipPath: mp4, accessToken: 'tok', persistOptions: () => {}, recordAttempt: () => {},
    }));
    assert.equal(xo.remoteId, 'tw_1');
  });
});

test('Multi-User Workspaces & RBAC enforce roles, comments, and audit logs when CLIPSMITH_MULTI_USER=1', async () => {
  await withTempEnv(async dir => {
    process.env.CLIPSMITH_MULTI_USER = '1';
    const mp4 = path.join(dir, 'v.mp4');
    fs.writeFileSync(mp4, Buffer.from('00000018667479706d703432', 'hex'));
    const db = getDb();
    const { job } = createJobRecord(db, {
      source_type: 'file', source_path: mp4, title: 'RBAC Job', preset: 'gaming', reframe_mode: 'dynamic_crop', target_count: 1,
    });
    const [clip] = replaceClips(db, job.id, [{
      hook: 'H', caption: 'C', rationale: 'R', tags: ['hook'], score: 85, duration_sec: 10, start_sec: 0, end_sec: 10, start_label: '0:00', end_label: '0:10',
    }]);

    const app = createApp({ disableWorker: true });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${app.address().port}`;
    try {
      const unauth = await fetch(`${base}/api/jobs`);
      assert.equal(unauth.status, 401);

      await fetch(`${base}/api/auth/register`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@x.com', name: 'Owner', password: 'password123' }),
      });
      await fetch(`${base}/api/auth/register`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'viewer@x.com', name: 'Viewer', password: 'password123', role: 'viewer' }),
      });

      const vLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'viewer@x.com', password: 'password123' }),
      });
      const vCookie = vLogin.headers.get('set-cookie').split(';')[0];

      assert.equal((await fetch(`${base}/api/jobs`, { headers: { Cookie: vCookie } })).status, 200);
      assert.equal((await fetch(`${base}/api/workspaces`, {
        method: 'POST', headers: { Cookie: vCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Team' }),
      })).status, 403);
      assert.equal((await fetch(`${base}/api/clips/${clip.id}/comments`, {
        method: 'POST', headers: { Cookie: vCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'Tighten cut @ 4s', timestamp_sec: 4 }),
      })).status, 201);

      const oLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@x.com', password: 'password123' }),
      });
      const oCookie = oLogin.headers.get('set-cookie').split(';')[0];
      const wsRes = await fetch(`${base}/api/workspaces`, {
        method: 'POST', headers: { Cookie: oCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Main Studio' }),
      });
      assert.equal(wsRes.status, 201);

      const audit = await (await fetch(`${base}/api/audit-logs`, { headers: { Cookie: oCookie } })).json();
      assert.ok(audit.logs.some(l => l.action === 'workspace:create'));

      const wsId = (await wsRes.json()).id;
      const wsJob = createJobRecord(db, {
        source_type: 'file', source_path: mp4, title: 'WS Scoped', preset: 'gaming', reframe_mode: 'dynamic_crop',
        workspace_id: wsId, target_count: 1,
      }).job;
      assert.equal(listJobs(db, { workspaceId: wsId }).length, 1);
      assert.equal(listJobs(db, { workspaceId: wsId })[0].id, wsJob.id);

      const analytics = await (await fetch(`${base}/api/workspaces/${wsId}/analytics`, { headers: { Cookie: oCookie } })).json();
      assert.equal(analytics.jobs, 1);
      const compRes = await fetch(`${base}/api/workspaces/${wsId}/compliance-export`, { headers: { Cookie: oCookie } });
      assert.equal(compRes.status, 200);
      const compData = await compRes.json();
      assert.equal(compData.workspace.id, wsId);

      await fetch(`${base}/api/auth/register`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'pub@x.com', name: 'Pub', password: 'password123', role: 'publisher' }),
      });
      const pLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'pub@x.com', password: 'password123' }),
      });
      const pCookie = pLogin.headers.get('set-cookie').split(';')[0];
      assert.equal((await fetch(`${base}/api/social/pause`, {
        method: 'POST', headers: { Cookie: pCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ paused: false }),
      })).status, 200);
      assert.equal((await fetch(`${base}/api/workspaces`, {
        method: 'POST', headers: { Cookie: pCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Deny' }),
      })).status, 403);

      assert.equal(typeof getHostMemorySnapshot().freeRamMb, 'number');
      assert.ok((await computeResourcePlan()).whisperWorkers >= 1);
    } finally {
      await new Promise(r => app.close(r));
    }
  });
});

test('A/B experiments, benchmark leaderboard, anonymized weight sharing, and PWA push APIs work', async () => {
  await withTempEnv(async () => {
    const app = createApp({ disableWorker: true });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${app.address().port}`;
    try {
      const exp = await (await fetch(`${base}/api/hermes/experiments`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Spread Check' }),
      })).json();
      assert.ok(['A', 'B', 'tie'].includes(exp.winner));

      const lb = await fetch(`${base}/api/hermes/leaderboard`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ suite: 'scoring', label: 'v3.2', f1: 0.84, wer: 0.06 }),
      });
      assert.equal(lb.status, 201);

      const exported = await (await fetch(`${base}/api/hermes/weights/export`)).json();
      assert.equal(exported.schema, 'clipsmith-weights-v1');
      assert.ok(exported.weights.length > 0);
      exported.weights[0].weight = 1.42;

      const imp = await (await fetch(`${base}/api/hermes/weights/import`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(exported),
      })).json();
      assert.ok(imp.updated >= 1);

      assert.ok(fs.existsSync(path.resolve('public/manifest.webmanifest')));
      assert.ok(fs.existsSync(path.resolve('public/sw.js')));
      const pushRes = await fetch(`${base}/api/push/subscribe`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: 'https://push.example.com/sub1', keys: { p256dh: 'k1', auth: 'a1' } }),
      });
      assert.equal(pushRes.status, 201);
    } finally {
      await new Promise(r => app.close(r));
    }
  });
});
