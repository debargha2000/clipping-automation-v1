import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import {
  createJobRecord,
  claimPublishTarget,
  insertPublishTargetsBatch,
  recoverInterruptedPublishTargets,
  replaceClips,
  upsertSocialAccount,
} from '../../server/db.js';
import { executePublishTarget } from '../../server/social/queue.js';
import { storeAccountTokens } from '../../server/social/vault.js';
import { withIsolatedApp } from '../helpers/test-env.js';

test('Social API guards, immutable trigger, crash recovery, and pre-retry dedupe work cleanly', async () => {
  await withIsolatedApp('clipsmith-social-api-', async ({ tmpRoot, base, db }) => {
    const prevKey = process.env.CLIPSMITH_SOCIAL_KEY;
    const prevYtApi = process.env.YOUTUBE_API_BASE;
    process.env.CLIPSMITH_SOCIAL_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

    let ytVerifyCalls = 0;
    const mockYt = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.startsWith('/youtube/v3/videos')) {
        ytVerifyCalls++;
        return res.end(JSON.stringify({ items: [{ id: 'yt_already_live', status: { privacyStatus: 'unlisted' } }] }));
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise(r => mockYt.listen(0, '127.0.0.1', r));
    process.env.YOUTUBE_API_BASE = `http://127.0.0.1:${mockYt.address().port}`;

    try {
      const mp4 = path.join(tmpRoot, 'clip.mp4');
      fs.writeFileSync(mp4, Buffer.from('mp4-ok'));
      const job = createJobRecord(db, { source_type: 'file', stream_url: '', source_path: mp4, title: 'Recovery Job', target_count: 2 }).job;
      const clips = replaceClips(db, job.id, [
        { start_sec: 0, end_sec: 10, duration_sec: 10, start_label: '0:00', end_label: '0:10', hook: 'Hook One', caption: 'C1', rationale: 'R', tags: ['clutch_play'], score: 92, base_score: 92, feedback_boost: 0, render_status: 'rendered', render_path: mp4 },
        { start_sec: 12, end_sec: 22, duration_sec: 10, start_label: '0:12', end_label: '0:22', hook: 'Hook Two', caption: 'C2', rationale: 'R', tags: ['hot_take'], score: 85, base_score: 85, feedback_boost: 0, render_status: 'not_rendered', render_path: null },
      ]);

      const yt = upsertSocialAccount(db, { platform: 'youtube', external_id: 'UC_REC', handle: '@rec' });
      const yt2 = upsertSocialAccount(db, { platform: 'youtube', external_id: 'UC_REC_2', handle: '@rec2' });
      storeAccountTokens(db, yt.id, { accessToken: 'secret-token-xyz', expiresAt: new Date(Date.now() + 3600_000).toISOString() });

      // Accounts GET never leaks encrypted token payload and advertises callbackUrls
      const acctBody = await (await fetch(`${base}/api/social/accounts`)).text();
      assert.ok(!acctBody.includes('secret-token-xyz') && !acctBody.includes('access_token_enc'));
      const acctJson = JSON.parse(acctBody);
      assert.ok(acctJson.callbackUrls?.youtube?.endsWith('/api/social/accounts/youtube/callback'));
      assert.equal(typeof acctJson.socialEnabled, 'boolean');

      // Dry-run publish-plan includes rendered clip and skips unrendered clip
      const planRes = await (await fetch(`${base}/api/jobs/${job.id}/publish-plan`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
      })).json();
      assert.equal(planRes.ok, true);
      assert.equal(planRes.planned.length, 2);
      assert.deepEqual(planRes.unrenderedClipIds, [clips[1].id]);

      // Reject identical captions across 2 accounts on same clip
      const dupRes = await fetch(`${base}/api/jobs/${job.id}/publish`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targets: [
            { clip_id: clips[0].id, account_id: yt.id, rendered_title: 'Same', rendered_caption: 'Identical caption' },
            { clip_id: clips[0].id, account_id: yt2.id, rendered_title: 'Same', rendered_caption: 'Identical caption' },
          ],
        }),
      });
      assert.equal(dupRes.status, 400);

      // Queue planned batch & verify SQLite immutable identity trigger
      const pubRes = await (await fetch(`${base}/api/jobs/${job.id}/publish`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targets: planRes.planned }),
      })).json();
      assert.equal(pubRes.count, 2);
      const tgtId = pubRes.targets[0].id;
      assert.throws(() => db.prepare('UPDATE publish_targets SET account_id = ? WHERE id = ?').run(yt2.id, tgtId), /immutable/);

      // Crash recovery resets uploading target with remote_id and pre-retry verify dedupes without re-uploading
      db.prepare("UPDATE publish_targets SET status = 'uploading', remote_id = 'yt_already_live' WHERE id = ?").run(tgtId);
      assert.equal(recoverInterruptedPublishTargets(db), 1);
      const deduped = await executePublishTarget(db, tgtId);
      assert.equal(deduped.status, 'published');
      assert.equal(ytVerifyCalls, 1);

      // Pause global toggle & cancel remaining queued target
      const pauseRes = await (await fetch(`${base}/api/social/pause`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paused: true }) })).json();
      assert.equal(pauseRes.globalPaused, true);
      const cancelRes = await (await fetch(`${base}/api/publish/targets/${pubRes.targets[1].id}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
      assert.equal(cancelRes.target.status, 'cancelled');

      const yt3 = upsertSocialAccount(db, { platform: 'youtube', external_id: 'UC_REC_3', handle: '@rec3' });
      const [activeTarget] = insertPublishTargetsBatch(db, [{
        job_id: job.id, clip_id: clips[0].id, account_id: yt3.id, platform: 'youtube',
        rendered_title: 'Active cancel', rendered_caption: 'C3', caption_hash: 'hc3',
      }]);
      db.prepare("UPDATE publish_targets SET status = 'uploading', locked_until = ? WHERE id = ?").run(new Date(Date.now() + 60_000).toISOString(), activeTarget.id);
      const activeCancel = await fetch(`${base}/api/publish/targets/${activeTarget.id}/cancel`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      const activeCancelBody = await activeCancel.json();
      assert.equal(activeCancel.status, 202);
      assert.equal(activeCancelBody.target.status, 'paused');
      assert.equal(activeCancelBody.target.last_error_code, 'CANCEL_REQUESTED');
      const retryAfterCancel = await fetch(`${base}/api/publish/targets/${activeTarget.id}/retry`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      assert.equal(retryAfterCancel.status, 400);
    } finally {
      await new Promise(r => mockYt.close(r));
      if (prevKey === undefined) delete process.env.CLIPSMITH_SOCIAL_KEY; else process.env.CLIPSMITH_SOCIAL_KEY = prevKey;
      if (prevYtApi === undefined) delete process.env.YOUTUBE_API_BASE; else process.env.YOUTUBE_API_BASE = prevYtApi;
    }
  });
});

test('A cancellation signal stops a publish before the provider request starts', async () => {
  const previous = {
    key: process.env.CLIPSMITH_SOCIAL_KEY,
    api: process.env.YOUTUBE_API_BASE,
  };
  process.env.CLIPSMITH_SOCIAL_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

  let providerCalls = 0;
  const mock = http.createServer((_req, res) => {
    providerCalls++;
    res.statusCode = 200;
    res.setHeader('Location', 'http://127.0.0.1/session');
    res.end();
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  process.env.YOUTUBE_API_BASE = `http://127.0.0.1:${mock.address().port}`;

  try {
    await withIsolatedApp('clipsmith-social-cancel-', async ({ tmpRoot, db }) => {
      const mp4 = path.join(tmpRoot, 'cancel.mp4');
      fs.writeFileSync(mp4, Buffer.from('clip-bytes'));
      const job = createJobRecord(db, { source_type: 'file', stream_url: '', source_path: mp4, title: 'Cancel', target_count: 1 }).job;
      const [clip] = replaceClips(db, job.id, [{
        start_sec: 0, end_sec: 10, duration_sec: 10, start_label: '0:00', end_label: '0:10',
        hook: 'Cancel test', caption: 'Caption', rationale: 'Test', tags: [], score: 80,
        base_score: 80, feedback_boost: 0, render_status: 'rendered', render_path: mp4,
      }]);
      const account = upsertSocialAccount(db, { platform: 'youtube', external_id: 'UC_CANCEL', handle: '@cancel' });
      storeAccountTokens(db, account.id, { accessToken: 'valid-test-token', expiresAt: new Date(Date.now() + 3600_000).toISOString() });
      const [target] = insertPublishTargetsBatch(db, [{
        job_id: job.id, clip_id: clip.id, account_id: account.id, platform: 'youtube',
        rendered_title: 'Cancel test', rendered_caption: 'Caption', caption_hash: 'cancel-hash',
      }]);

      const result = await executePublishTarget(db, target.id, { isCancelled: () => true });
      assert.equal(result.status, 'cancelled');
      assert.equal(providerCalls, 0);
    });
  } finally {
    await new Promise(resolve => mock.close(resolve));
    if (previous.key === undefined) delete process.env.CLIPSMITH_SOCIAL_KEY; else process.env.CLIPSMITH_SOCIAL_KEY = previous.key;
    if (previous.api === undefined) delete process.env.YOUTUBE_API_BASE; else process.env.YOUTUBE_API_BASE = previous.api;
  }
});

test('A publish target is atomically claimed by only one worker', async () => {
  await withIsolatedApp('clipsmith-social-claim-', async ({ db }) => {
    const job = createJobRecord(db, { source_type: 'file', stream_url: '', source_path: '', title: 'Claim', target_count: 1 }).job;
    const [clip] = replaceClips(db, job.id, [{
      start_sec: 0, end_sec: 10, duration_sec: 10, start_label: '0:00', end_label: '0:10',
      hook: 'Claim test', caption: 'Caption', rationale: 'Test', tags: [], score: 80,
      base_score: 80, feedback_boost: 0, render_status: 'rendered', render_path: 'claim.mp4',
    }]);
    const account = upsertSocialAccount(db, { platform: 'youtube', external_id: 'UC_CLAIM', handle: '@claim' });
    const [target] = insertPublishTargetsBatch(db, [{
      job_id: job.id, clip_id: clip.id, account_id: account.id, platform: 'youtube',
      rendered_title: 'Claim', rendered_caption: 'Caption', caption_hash: 'claim-hash',
    }]);
    const now = new Date().toISOString();
    const lease = new Date(Date.now() + 60_000).toISOString();
    const first = claimPublishTarget(db, target.id, now, lease);
    const competing = claimPublishTarget(db, target.id, now, lease);
    assert.equal(first.status, 'uploading');
    assert.equal(first.attempts, 1);
    assert.equal(competing, null);
  });
});
