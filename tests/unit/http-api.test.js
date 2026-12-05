import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { replaceClips, replaceTranscript, updateJob } from '../../server/db.js';
import { loadSignalsOverview } from '../../server/pipeline.js';
import { rawHttpRequest, withIsolatedApp } from '../helpers/test-env.js';

test('HTTP security: malformed URL, bad origin, traversal, confinement, suffix range', async () => {
  const prevMaxUpload = process.env.CLIPSMITH_MAX_UPLOAD_BYTES;
  await withIsolatedApp(
    'clipsmith-sec-',
    async ({ tmpRoot, dbPath, port }) => {
      assert.equal((await rawHttpRequest(port, { path: '/%E0%A4%A' })).status, 400);
      assert.equal((await rawHttpRequest(port, { path: '/api/health' })).status, 200);
      assert.equal((await rawHttpRequest(port, { path: '/api/health', headers: { Origin: 'https://evil.example' } })).status, 403);

      const del = await rawHttpRequest(port, { method: 'DELETE', path: '/api/jobs/%2e%2e' });
      assert.ok(del.status === 400 || del.status === 404);
      assert.equal((await rawHttpRequest(port, { method: 'DELETE', path: '/api/jobs/not-a-uuid' })).status, 400);
      assert.ok(fs.existsSync(dbPath));

      const sibling = await rawHttpRequest(port, { path: '/../dist-evil/secret.txt' });
      assert.ok(!sibling.body.includes('TOPSECRET'));

      assert.equal((await rawHttpRequest(port, {
        method: 'POST', path: '/api/jobs',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_type: 'url', stream_url: 'https://example.com/v.mp4' }),
      })).status, 400);

      assert.equal((await rawHttpRequest(port, {
        method: 'POST', path: '/api/jobs',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_type: 'file', source_path: dbPath }),
      })).status, 400);

      assert.equal((await rawHttpRequest(port, {
        method: 'POST', path: '/api/upload',
        headers: { 'X-Filename': 'evil.exe', 'Content-Type': 'application/octet-stream' },
        body: Buffer.from('MZ'),
      })).status, 400);

      process.env.CLIPSMITH_MAX_UPLOAD_BYTES = '4';
      const big = await rawHttpRequest(port, {
        method: 'POST', path: '/api/upload',
        headers: { 'X-Filename': 'clip.mp4', 'Content-Type': 'application/octet-stream' },
        body: Buffer.from('0123456789abcdef'),
      });
      assert.equal(big.status, 413);
      if (prevMaxUpload === undefined) delete process.env.CLIPSMITH_MAX_UPLOAD_BYTES;
      else process.env.CLIPSMITH_MAX_UPLOAD_BYTES = prevMaxUpload;

      const jobId = '11111111-1111-4111-8111-111111111111';
      const clipDir = path.join(tmpRoot, 'jobs', jobId, 'clips');
      fs.mkdirSync(clipDir, { recursive: true });
      fs.writeFileSync(path.join(clipDir, 'x.mp4'), Buffer.from('0123456789'));

      const suffix = await rawHttpRequest(port, { path: `/media/jobs/${jobId}/clips/x.mp4`, headers: { Range: 'bytes=-4' } });
      assert.equal(suffix.status, 206);
      assert.equal(suffix.body, '6789');
      assert.equal(suffix.headers['content-range'], 'bytes 6-9/10');

      const headRes = await rawHttpRequest(port, { method: 'HEAD', path: `/media/jobs/${jobId}/clips/x.mp4` });
      assert.equal(headRes.status, 200);
      assert.equal(headRes.headers['content-length'], '10');
      assert.equal(headRes.body, '');

      assert.equal((await rawHttpRequest(port, { method: 'POST', path: '/api/clips/not-a-uuid/rerender' })).status, 400);
    },
    {
      prepareDist: tmpRoot => {
        const distDir = path.join(tmpRoot, 'dist');
        fs.mkdirSync(distDir, { recursive: true });
        fs.writeFileSync(path.join(distDir, 'index.html'), '<html><head></head><body>APP</body></html>');
        fs.mkdirSync(path.join(tmpRoot, 'dist-evil'), { recursive: true });
        fs.writeFileSync(path.join(tmpRoot, 'dist-evil', 'secret.txt'), 'TOPSECRET');
        return distDir;
      },
    }
  );
});

test('Multi-batch API routes (/more-clips, /source, /jobs validation)', async () => {
  await withIsolatedApp('clipsmith-batch-api-', async ({ tmpRoot, base, db }) => {
    const badPolicy = await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_type: 'url', stream_url: 'https://example.com/vod.mp4', authorized: true, render_policy: 'bogus_policy',
      }),
    });
    assert.equal(badPolicy.status, 400);

    const okCreate = await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_type: 'url',
        stream_url: 'https://youtu.be/abcXYZ123?si=track',
        authorized: true,
        discovery_mode: 'all_best',
        render_policy: 'top_n',
        render_top_n: 4,
        min_score: 60,
        target_count: 25,
      }),
    });
    assert.equal(okCreate.status, 201);
    const { job } = await okCreate.json();
    assert.equal(job.discovery_mode, 'all_best');
    assert.equal(job.render_policy, 'top_n');
    assert.equal(job.source_key, 'yt:abcXYZ123');

    const dummyVid = path.join(tmpRoot, 'jobs', job.id, 'source.mp4');
    fs.mkdirSync(path.dirname(dummyVid), { recursive: true });
    fs.writeFileSync(dummyVid, Buffer.from('0123456789ABCDEF'));
    updateJob(db, job.id, { status: 'done', source_path: dummyVid, duration_sec: 120 });
    replaceTranscript(db, job.id, [
      { start_sec: 2, end_sec: 14, text: 'First big highlight with unbelievable play!' },
      { start_sec: 28, end_sec: 44, text: 'Second controversial hot take nobody saw coming?' },
      { start_sec: 64, end_sec: 82, text: 'Third insane moment in the late game comeback!' },
      { start_sec: 92, end_sec: 112, text: 'Fourth hilarious storytime from earlier today!' },
    ]);
    replaceClips(db, job.id, [{
      start_sec: 2, end_sec: 14, duration_sec: 12,
      start_label: '0:02', end_label: '0:14',
      hook: 'First big highlight', caption: 'Cap', excerpt: 'First big highlight',
      rationale: 'Peak 1', tags: ['clutch_play'], thumbnail_concept: '',
      score: 80, base_score: 80, feedback_boost: 0, render_status: 'not_rendered',
    }]);

    const srcRange = await fetch(`${base}/api/jobs/${job.id}/source`, { headers: { Range: 'bytes=2-5' } });
    assert.equal(srcRange.status, 206);
    assert.equal(await srcRange.text(), '2345');

    const moreRes = await fetch(`${base}/api/jobs/${job.id}/more-clips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'fixed', count: 2, render_top_n: 0 }),
    });
    assert.equal(moreRes.status, 200);
    const moreBody = await moreRes.json();
    assert.equal(moreBody.batch_index, 2);
    assert.ok(moreBody.clips.length >= 1 && moreBody.clips[0].render_status === 'not_rendered');
    assert.ok(!moreBody.clips.some(c => Math.abs(c.start_sec - 2) < 6));
  });
});

test('Manual clip POST, trim bounds PUT cache invalidation, and job options API', async () => {
  await withIsolatedApp('clipsmith-edit-api-', async ({ tmpRoot, base, db }) => {
    const badStyle = await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_type: 'url', stream_url: 'https://example.com/v.mp4', authorized: true, subtitle_style: 'neon_bogus',
      }),
    });
    assert.equal(badStyle.status, 400);

    const createRes = await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_type: 'url',
        stream_url: 'https://example.com/v.mp4',
        authorized: true,
        reframe_mode: 'split_screen',
        hermes_reasoning: 'high',
        subtitle_style: 'clean',
        show_hook_banner: false,
      }),
    });
    assert.equal(createRes.status, 201);
    const { job } = await createRes.json();
    assert.equal(job.reframe_mode, 'split_screen');
    assert.equal(job.hermes_reasoning, 'high');
    assert.equal(job.subtitle_style, 'clean');
    assert.equal(job.show_hook_banner, false);

    const jobDir = path.join(tmpRoot, 'jobs', job.id);
    fs.mkdirSync(jobDir, { recursive: true });
    fs.writeFileSync(path.join(jobDir, 'signals.json'), JSON.stringify({
      version: 2,
      audioTimeline: [{ t: 10, rms_db: -10 }],
      visualTimeline: [{ t: 10, mafd: 8, sceneScore: 9 }],
      heatmap: [],
      chapters: [],
      hotspots: [{ peak_sec: 12, start_sec: 4, end_sec: 22, peak_score: 85, signal_count: 2, reasons: ['Audio spike'] }],
      curveSummary: [0.4, 2.8, 0.5],
    }));
    updateJob(db, job.id, { status: 'done', duration_sec: 120 });
    replaceTranscript(db, job.id, [
      { start_sec: 4, end_sec: 14, text: 'Watch this clutch setup into huge reveal!' },
      { start_sec: 15, end_sec: 25, text: 'Wait wait no way he pulled that off!' },
    ]);

    const fetched = await (await fetch(`${base}/api/jobs/${job.id}`)).json();
    assert.equal(fetched.signals.hotspots.length, 1);
    assert.equal(fetched.signals.curve.length, 3);
    assert.ok(loadSignalsOverview(path.join(tmpRoot, 'jobs'), job.id));

    const manualRes = await fetch(`${base}/api/jobs/${job.id}/clips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start_sec: 4, end_sec: 22 }),
    });
    assert.equal(manualRes.status, 201);
    const { clip: manualClip } = await manualRes.json();
    assert.equal(manualClip.render_status, 'not_rendered');
    assert.ok(manualClip.subtitle_path && fs.existsSync(manualClip.subtitle_path));

    const fakeMp4 = path.join(jobDir, 'clips', `${manualClip.id}.mp4`);
    fs.mkdirSync(path.dirname(fakeMp4), { recursive: true });
    fs.writeFileSync(fakeMp4, 'old-mp4');
    db.prepare(`UPDATE clips SET render_status = 'rendered', render_path = ?, render_url = ? WHERE id = ?`)
      .run(fakeMp4, `/media/jobs/${job.id}/clips/${manualClip.id}.mp4`, manualClip.id);

    assert.equal((await fetch(`${base}/api/clips`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: manualClip.id, start_sec: 15, end_sec: 15.5 }),
    })).status, 400);

    const trimRes = await fetch(`${base}/api/clips`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: manualClip.id, start_sec: 6, end_sec: 20 }),
    });
    assert.equal(trimRes.status, 200);
    const trimmed = await trimRes.json();
    assert.equal(trimmed.duration_sec, 14);
    assert.equal(trimmed.render_status, 'not_rendered');
    assert.equal(fs.existsSync(fakeMp4), false);
  });
});
