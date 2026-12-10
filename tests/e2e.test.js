import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.js';
import { closeDb } from '../server/db.js';
import { probeMedia } from '../server/pipeline.js';
import {
  createSpokenTestVideo,
  waitForClipRendered,
  waitForJobTerminal,
} from './helpers/media-fixture.js';

const POLL_MS = 250;

test('End-to-end acceptance (staged): upload, transcribe, Hermes selection, 9:16 render, batch ZIP, feedback ranking, retry, cached top-N, on-demand render', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-e2e-'));
  const prevDataDir = process.env.CLIPSMITH_DATA_DIR;
  process.env.CLIPSMITH_DATA_DIR = tmpRoot;
  const dbPath = path.join(tmpRoot, 'clipsmith.db');

  let server;
  let base;
  let base2;
  let jobId;
  let job2Id;
  let bundle;
  let bundle2;
  let videoBuf;
  let unrendered2;

  const closeServer = async () => {
    if (!server) return;
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    server = null;
  };

  try {
    const testVideo = path.join(tmpRoot, 'authorized_test.mp4');
    await createSpokenTestVideo(testVideo);
    const sourceMeta = await probeMedia(testVideo);
    assert.ok(sourceMeta.durationSec >= 10, `Expected >=10s spoken test video, got ${sourceMeta.durationSec}`);

    const app = createApp({ dbPath });
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${server.address().port}`;

    await t.test('1. health, upload and job creation', async () => {
      const health = await (await fetch(`${base}/api/health`)).json();
      assert.equal(health.binaries.ffmpeg, true);
      assert.equal(health.binaries.python, true);

      videoBuf = fs.readFileSync(testVideo);
      const upRes = await fetch(`${base}/api/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'authorized_test.mp4' },
        body: videoBuf,
      });
      assert.equal(upRes.status, 201);
      const uploaded = await upRes.json();
      assert.ok(fs.existsSync(uploaded.file_path));

      const createRes = await fetch(`${base}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_type: 'file',
          source_path: uploaded.file_path,
          title: 'E2E Acceptance Recording',
          preset: 'podcast',
          reframe_mode: 'blur_fit',
          target_count: 2,
          authorized: true,
        }),
      });
      assert.equal(createRes.status, 201);
      ({ id: jobId } = await createRes.json());
    });

    await t.test('2. pipeline completes with transcript, signals and clips', async () => {
      bundle = await waitForJobTerminal(base, jobId, POLL_MS);
      assert.equal(bundle.job.status, 'done', `Pipeline failed: ${bundle.job.error_message}`);
      assert.ok(bundle.transcript.length >= 1, 'Expected faster-whisper transcript segments');
      assert.ok(bundle.clips.length >= 2, `Expected multiple distinct clips, got ${bundle.clips.length}`);

      const signalsPath = path.join(tmpRoot, 'jobs', jobId, 'signals.json');
      assert.ok(fs.existsSync(signalsPath), 'Expected signals.json to be persisted after transcribe');
      const savedSignals = JSON.parse(fs.readFileSync(signalsPath, 'utf8'));
      assert.ok(Array.isArray(savedSignals.audioTimeline) && savedSignals.audioTimeline.length >= 5);
      assert.ok(Array.isArray(savedSignals.visualTimeline) && savedSignals.visualTimeline.length >= 5);
    });

    await t.test('3. every clip is rendered 1080x1920 with audio, downloadable and subtitled', async () => {
      for (const clip of bundle.clips) {
        assert.equal(clip.render_status, 'rendered');
        assert.ok(clip.render_url && clip.rationale.length > 5);

        const clipMeta = await probeMedia(clip.render_path);
        assert.equal(clipMeta.width, 1080);
        assert.equal(clipMeta.height, 1920);
        assert.equal(clipMeta.hasAudio, true);

        assert.equal((await fetch(`${base}${clip.render_url}`, { headers: { Range: 'bytes=0-511' } })).status, 206);
        const dlRes = await fetch(`${base}/api/clips/${clip.id}/download`);
        assert.equal(dlRes.status, 200);
        assert.ok((await dlRes.arrayBuffer()).byteLength > 5000);

        const srtRes = await fetch(`${base}/api/clips/${clip.id}/subtitles`);
        assert.equal(srtRes.status, 200);
        assert.ok((await srtRes.text()).includes('-->'));
      }
    });

    await t.test('4. batch ZIP contains the clips and a manifest', async () => {
      const zipRes = await fetch(`${base}/api/jobs/${jobId}/batch`);
      assert.equal(zipRes.status, 200);
      assert.equal(zipRes.headers.get('content-type'), 'application/zip');
      const zipBuf = Buffer.from(await zipRes.arrayBuffer());
      assert.equal(zipBuf.slice(0, 2).toString('utf8'), 'PK');
      assert.ok(zipBuf.includes('manifest.json') && zipBuf.includes('.mp4'));
    });

    await t.test('5. feedback rescore boosts the approved clip', async () => {
      const bottomClip = bundle.clips[bundle.clips.length - 1];
      const beforeBottomScore = bottomClip.score;
      const beforeBottomBoost = Number(bottomClip.feedback_boost || 0);

      assert.equal((await fetch(`${base}/api/clips`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: bottomClip.id, status: 'approved' }),
      })).status, 200);

      assert.equal((await fetch(`${base}/api/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clip_id: bottomClip.id, decision: 'metrics', views: 45000, retention_pct: 85, ctr_pct: 12, viewer_rating: 5, notes: 'High retention opener',
        }),
      })).status, 201);

      const rescored = await (await fetch(`${base}/api/jobs/${jobId}/rescore`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
      const afterBottom = rescored.clips.find(c => c.id === bottomClip.id);
      assert.ok(Number(afterBottom.feedback_boost) > beforeBottomBoost && (beforeBottomScore >= 99 || afterBottom.score > beforeBottomScore));
    });

    await t.test('6. job persists across restart, bad URL rejected, retry from edit works', async () => {
      await closeServer();
      const app2 = createApp({ dbPath });
      await new Promise(resolve => { server = app2.listen(0, '127.0.0.1', resolve); });
      base2 = `http://127.0.0.1:${server.address().port}`;

      const persisted = await (await fetch(`${base2}/api/jobs?id=${jobId}`)).json();
      assert.equal(persisted.job.status, 'done');
      assert.equal(persisted.clips.length, bundle.clips.length);

      const badRes = await fetch(`${base2}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_type: 'url', stream_url: 'ftp://invalid.example.com/video.mp4', title: 'Failed Retry Test', preset: 'gaming', target_count: 2, authorized: true }),
      });
      assert.equal(badRes.status, 400);
      assert.ok((await badRes.json()).error.includes('Unsupported URL scheme'));

      const retryRes = await fetch(`${base2}/api/jobs/${jobId}/retry`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage: 'edit' }),
      });
      assert.equal(retryRes.status, 200);
      assert.equal((await waitForJobTerminal(base2, jobId, POLL_MS)).job.status, 'done');
    });

    await t.test('7. more-clips appends the next batch', async () => {
      const moreRes = await fetch(`${base2}/api/jobs/${jobId}/more-clips`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'all_best', render_top_n: 0 }),
      });
      assert.equal(moreRes.status, 200);
      const moreBody = await moreRes.json();
      if (!moreBody.exhausted && moreBody.clips.length > 0) {
        assert.equal(moreBody.batch_index, 2);
        assert.equal(moreBody.clips[0].render_status, 'not_rendered');
      }
    });

    await t.test('8. cached top-N job reuses transcript and defers non-top renders', async () => {
      const uploaded2 = await (await fetch(`${base2}/api/upload`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'authorized_test_cached.mp4' }, body: videoBuf,
      })).json();
      ({ id: job2Id } = await (await fetch(`${base2}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_type: 'file', source_path: uploaded2.file_path, title: 'E2E Top-N On-Demand Cached',
          preset: 'podcast', reframe_mode: 'blur_fit', discovery_mode: 'fixed', render_policy: 'top_n', render_top_n: 1, target_count: 2, authorized: true,
        }),
      })).json());

      bundle2 = await waitForJobTerminal(base2, job2Id, POLL_MS);
      assert.equal(bundle2.job.status, 'done', `Top-N job failed: ${bundle2.job.error_message}`);
      assert.ok(bundle2.stages.find(s => s.key === 'transcribe').note.includes('Reused cached transcript'));

      const rendered2 = bundle2.clips.filter(c => c.render_status === 'rendered');
      unrendered2 = bundle2.clips.filter(c => c.render_status === 'not_rendered');
      assert.equal(rendered2.length, 1);
      assert.ok(unrendered2.length >= 1);
      assert.equal((await fetch(`${base2}/api/jobs/${job2Id}/source`, { headers: { Range: 'bytes=0-255' } })).status, 206);
    });

    await t.test('9. on-demand render of a deferred clip completes', async () => {
      const onDemandTarget = unrendered2[0];
      assert.equal((await fetch(`${base2}/api/clips/${onDemandTarget.id}/render`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 202);
      const afterOnDemand = await waitForClipRendered(base2, job2Id, onDemandTarget.id, POLL_MS);
      assert.equal(afterOnDemand.render_status, 'rendered', `On-demand render failed: ${afterOnDemand.error_message}`);
      const odMeta = await probeMedia(afterOnDemand.render_path);
      assert.equal(odMeta.width, 1080);
      assert.equal(odMeta.height, 1920);
      assert.equal(odMeta.hasAudio, true);
    });
  } finally {
    await closeServer();
    closeDb();
    if (prevDataDir === undefined) delete process.env.CLIPSMITH_DATA_DIR;
    else process.env.CLIPSMITH_DATA_DIR = prevDataDir;
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }); } catch {}
  }
});
