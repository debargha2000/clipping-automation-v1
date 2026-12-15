import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase, createJobRecord, replaceClips, replaceTranscript, updateJob, updateStage } from '../../server/db.js';
import { createRenderCoordinator } from '../../server/http/render-coordinator.js';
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

    fs.writeFileSync(fakeMp4, 'crop-old-mp4');
    db.prepare("UPDATE clips SET render_status = 'rendered', render_path = ?, render_url = ? WHERE id = ?")
      .run(fakeMp4, `/media/jobs/${job.id}/clips/${manualClip.id}.mp4`, manualClip.id);
    const cropRes = await fetch(`${base}/api/clips`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: manualClip.id, framing_x: 0.8 }),
    });
    assert.equal(cropRes.status, 200);
    const cropped = await cropRes.json();
    assert.equal(cropped.framing_x, 0.8);
    assert.equal(cropped.render_status, 'not_rendered');
    assert.equal(fs.existsSync(fakeMp4), false, 'changing crop must invalidate the old render');
    assert.equal((await fetch(`${base}/api/clips`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: manualClip.id, framing_x: 1.5 }),
    })).status, 400);

    const health = await (await fetch(`${base}/api/health`)).json();
    assert.ok(health.resources && health.resources.cpuCount >= 1 && health.resources.renderWorkers >= 1);
    assert.ok(Array.isArray(health.hermes?.reasoningCaps?.supportedEfforts));

    const advRes = await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_type: 'url',
        stream_url: 'https://example.com/demo-fast.mp4',
        authorized: true,
        preset: 'podcast',
        reframe_mode: 'dynamic_crop',
        hermes_reasoning: 'xhigh',
        hermes_model: 'qwen/qwen4-35b-a3b',
        source_quality: '720',
      }),
    });
    assert.equal(advRes.status, 201);
    const { job: advJob } = await advRes.json();
    assert.equal(advJob.hermes_reasoning, 'xhigh');
    assert.equal(advJob.hermes_model, 'qwen/qwen4-35b-a3b');
    assert.equal(advJob.source_quality, '720');

    for (const q of ['480', '360']) {
      const qRes = await fetch(`${base}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_type: 'url',
          stream_url: `https://example.com/marathon-${q}.mp4`,
          authorized: true,
          source_quality: q,
        }),
      });
      assert.equal(qRes.status, 201);
      const { job: qJob } = await qRes.json();
      assert.equal(qJob.source_quality, q);
    }

    const badQualityRes = await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_type: 'url',
        stream_url: 'https://example.com/bad-q.mp4',
        authorized: true,
        source_quality: '240',
      }),
    });
    assert.equal(badQualityRes.status, 400);

    // Pause, resume from mid-stage checkpoint, and cancel while paused
    updateJob(db, advJob.id, { status: 'processing', current_stage: 'transcribe' });
    updateStage(db, advJob.id, 'ingest', { status: 'done' });
    updateStage(db, advJob.id, 'transcribe', { status: 'running', progress: 47 });
    const pauseRes = await fetch(`${base}/api/jobs/${advJob.id}/pause`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(pauseRes.status, 200);
    const pausedBundle = await (await fetch(`${base}/api/jobs/${advJob.id}`)).json();
    assert.equal(pausedBundle.job.status, 'paused');
    assert.equal(pausedBundle.stages.find(s => s.key === 'transcribe').status, 'paused');
    assert.equal(pausedBundle.stages.find(s => s.key === 'transcribe').progress, 47);

    const resumeRes = await fetch(`${base}/api/jobs/${advJob.id}/resume`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(resumeRes.status, 200);
    assert.equal((await resumeRes.json()).fromStage, 'transcribe');

    // Pause again and test cancelling while paused
    updateJob(db, advJob.id, { status: 'processing', current_stage: 'transcribe' });
    updateStage(db, advJob.id, 'transcribe', { status: 'running' });
    await fetch(`${base}/api/jobs/${advJob.id}/pause`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const cancelPaused = await fetch(`${base}/api/jobs/${advJob.id}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(cancelPaused.status, 200);
    assert.equal((await (await fetch(`${base}/api/jobs/${advJob.id}`)).json()).job.status, 'cancelled');
    assert.equal((await fetch(`${base}/api/jobs/${job.id}/pause`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 409);

    // On-demand render-clips scope=failed, paused conflict guard, & DELETE abort cleanup
    const rSrc = path.join(tmpRoot, 'ondemand-src.mp4');
    fs.writeFileSync(rSrc, 'placeholder');
    const rBundle = createJobRecord(db, {
      source_type: 'file',
      stream_url: '',
      source_path: rSrc,
      title: 'On-Demand Scope Test',
      target_count: 6,
    });
    const insertedClips = replaceClips(db, rBundle.job.id, [
      {
        start_sec: 1, end_sec: 10, duration_sec: 9, start_label: '0:01', end_label: '0:10',
        hook: 'Failed clip', caption: 'c', excerpt: 'e', rationale: 'r', tags: ['moment'],
        score: 80, base_score: 80, feedback_boost: 0, render_status: 'failed', error_message: 'EPERM test',
      },
      {
        start_sec: 12, end_sec: 22, duration_sec: 10, start_label: '0:12', end_label: '0:22',
        hook: 'Unrendered clip', caption: 'c2', excerpt: 'e2', rationale: 'r2', tags: ['moment'],
        score: 75, base_score: 75, feedback_boost: 0, render_status: 'not_rendered',
      },
    ]);
    const failedClip = insertedClips[0];
    updateJob(db, rBundle.job.id, { status: 'paused', current_stage: 'render' });
    assert.equal((await fetch(`${base}/api/clips/${failedClip.id}/render`, { method: 'POST', body: '{}' })).status, 409);
    assert.equal((await fetch(`${base}/api/jobs/${rBundle.job.id}/render-clips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'failed' }),
    })).status, 409);

    updateJob(db, rBundle.job.id, { status: 'done', current_stage: 'package' });
    const noApprovedRes = await fetch(`${base}/api/jobs/${rBundle.job.id}/render-clips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'approved' }),
    });
    assert.equal(noApprovedRes.status, 200);
    assert.equal((await noApprovedRes.json()).queued, 0);

    const retryFailedRes = await fetch(`${base}/api/jobs/${rBundle.job.id}/render-clips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'failed' }),
    });
    assert.equal(retryFailedRes.status, 202);
    const retryBody = await retryFailedRes.json();
    assert.equal(retryBody.queued, 1);
    assert.deepEqual(retryBody.clip_ids, [failedClip.id]);

    assert.equal((await fetch(`${base}/api/jobs/${rBundle.job.id}`, { method: 'DELETE' })).status, 200);

    // Storage audit, reconcile (archive orphans + repair missing + ZIP export sync + source delete safety)
    const upSrc = path.join(tmpRoot, 'uploads', 'rec-src.mp4');
    fs.mkdirSync(path.dirname(upSrc), { recursive: true });
    fs.writeFileSync(upSrc, 'src-video-payload');
    const stJob1 = createJobRecord(db, { source_type: 'file', stream_url: '', source_path: upSrc, title: 'Storage Sync 1', target_count: 2 });
    const stJob2 = createJobRecord(db, { source_type: 'file', stream_url: '', source_path: upSrc, title: 'Storage Sync 2', target_count: 2 });
    updateJob(db, stJob1.job.id, { status: 'done', current_stage: 'package' });
    updateJob(db, stJob2.job.id, { status: 'done', current_stage: 'package' });
    const [okClip, missClip] = replaceClips(db, stJob1.job.id, [
      { start_sec: 1, end_sec: 8, duration_sec: 7, start_label: '0:01', end_label: '0:08', hook: 'Rendered clip', caption: 'ok', rationale: 'r', tags: ['moment'], score: 85, render_status: 'rendered' },
      { start_sec: 10, end_sec: 18, duration_sec: 8, start_label: '0:10', end_label: '0:18', hook: 'Ghost clip', caption: 'miss', rationale: 'r', tags: ['moment'], score: 80, render_status: 'rendered' },
    ]);
    const stClipsDir = path.join(tmpRoot, 'jobs', stJob1.job.id, 'clips');
    fs.mkdirSync(stClipsDir, { recursive: true });
    const stOkMp4 = path.join(stClipsDir, `${okClip.id}.mp4`);
    const stMissMp4 = path.join(stClipsDir, `${missClip.id}.mp4`);
    const stOrphanMp4 = path.join(stClipsDir, '22222222-2222-4222-8222-222222222222.mp4');
    fs.writeFileSync(stOkMp4, 'mp4-ok-bytes');
    fs.writeFileSync(stOrphanMp4, 'orphan-bytes');
    db.prepare('UPDATE clips SET render_path = ? WHERE id = ?').run(stOkMp4, okClip.id);
    db.prepare('UPDATE clips SET render_path = ? WHERE id = ?').run(stMissMp4, missClip.id);

    const allStore = await (await fetch(`${base}/api/storage`)).json();
    assert.ok(allStore.totals.orphanFiles >= 1 && allStore.totals.missingRendered >= 1);

    const jobStoreRes = await fetch(`${base}/api/jobs/${stJob1.job.id}/storage`);
    assert.equal(jobStoreRes.status, 200);
    const jobStore = await jobStoreRes.json();
    assert.equal(jobStore.drift.orphanMp4s.length, 1);
    assert.equal(jobStore.drift.missingRendered.length, 1);

    // Deleting a source shared by stJob2 must be skipped safely
    const recSharedRes = await fetch(`${base}/api/jobs/${stJob1.job.id}/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deleteSource: true }),
    });
    assert.equal(recSharedRes.status, 200);
    const recShared = await recSharedRes.json();
    assert.equal(recShared.repaired.length, 1);
    assert.equal(recShared.archived.length, 1);
    assert.equal(recShared.sourceDeleted, false);
    assert.ok(recShared.sourceDeleteSkipped);
    assert.equal(fs.existsSync(upSrc), true);

    // ZIP batch export must succeed with reconciled DB-rendered clip only (no crash on repaired missing clip)
    const zipRes = await fetch(`${base}/api/jobs/${stJob1.job.id}/batch`);
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get('content-type'), 'application/zip');
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    assert.ok(zipBuf.includes('01_rendered_clip.mp4'));
    assert.equal(zipBuf.includes('ghost_clip'), false);
    assert.equal(zipBuf.includes('22222222'), false);

    // Workstream 4 HTTP E2E: approve/reject + metrics -> hermes_memory weights move -> rescore updates boosts & flips ranking
    const [rClipA, rClipB] = replaceClips(db, stJob2.job.id, [
      { start_sec: 1, end_sec: 10, duration_sec: 9, start_label: '0:01', end_label: '0:10', hook: 'Tutorial explanation step by step long hook text', caption: 'c', rationale: 'r', tags: ['tutorial_tip'], score: 78, base_score: 78, feedback_boost: 0, render_status: 'not_rendered' },
      { start_sec: 15, end_sec: 25, duration_sec: 10, start_label: '0:15', end_label: '0:25', hook: 'Clutch!', caption: 'c', rationale: 'r', tags: ['clutch_play'], score: 75, base_score: 75, feedback_boost: 0, render_status: 'not_rendered' },
    ]);
    await fetch(`${base}/api/clips`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: rClipA.id, status: 'rejected', rejection_reason: 'Too slow' }),
    });
    await fetch(`${base}/api/clips`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: rClipB.id, status: 'approved' }),
    });
    await fetch(`${base}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clip_id: rClipB.id, decision: 'metrics', views: 85000, retention_pct: 84, ctr_pct: 11, viewer_rating: 5 }),
    });
    const hAfter = await (await fetch(`${base}/api/hermes`)).json();
    assert.ok(hAfter.metrics.totalFeedback >= 3);
    assert.ok(hAfter.memory.some(m => m.tag === 'clutch_play' && m.sample_size >= 2 && m.weight > 1));
    assert.ok(hAfter.memory.some(m => m.tag === 'tutorial_tip' && m.sample_size >= 1 && m.weight < 1));

    const rescoreRes = await (await fetch(`${base}/api/jobs/${stJob2.job.id}/rescore`, { method: 'POST', body: '{}' })).json();
    const aRescored = rescoreRes.clips.find(c => c.id === rClipA.id);
    const bRescored = rescoreRes.clips.find(c => c.id === rClipB.id);
    assert.ok(bRescored.feedback_boost > aRescored.feedback_boost);
    assert.ok(bRescored.score > aRescored.score, `Expected approved clip B (${bRescored.score}) to overtake rejected clip A (${aRescored.score})`);
  });
});

test('render coordinator abortJobRenders restores queued clips without leaving rendering rows', async () => {
  const db = createDatabase(':memory:');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-coord-'));
  try {
    const srcPath = path.join(tmpDir, 'src.mp4');
    fs.writeFileSync(srcPath, 'not-a-valid-mp4');
    const b = createJobRecord(db, { source_type: 'file', stream_url: '', source_path: srcPath, title: 'Coord Abort Test', target_count: 6 });
    const [c1, c2] = replaceClips(db, b.job.id, [
      {
        start_sec: 1, end_sec: 10, duration_sec: 9, start_label: '0:01', end_label: '0:10',
        hook: 'Clip 1', caption: 'c1', excerpt: 'e1', rationale: 'r1', tags: ['moment'],
        score: 80, base_score: 80, feedback_boost: 0, render_status: 'not_rendered',
      },
      {
        start_sec: 12, end_sec: 22, duration_sec: 10, start_label: '0:12', end_label: '0:22',
        hook: 'Clip 2', caption: 'c2', excerpt: 'e2', rationale: 'r2', tags: ['moment'],
        score: 79, base_score: 79, feedback_boost: 0, render_status: 'not_rendered',
      },
    ]);
    const coord = createRenderCoordinator({ db, dirs: { jobsDir: tmpDir } });
    const batchPromise = coord.queueBackgroundClipRenders(b.job.id, [c1.id, c2.id]);
    coord.abortJobRenders(b.job.id);
    await batchPromise;
    const rows = db.prepare('SELECT render_status FROM clips WHERE job_id = ?').all(b.job.id);
    assert.ok(rows.every(r => r.render_status === 'not_rendered'));
    assert.equal(coord.isClipRendering(c1.id), false);
    assert.equal(coord.isClipRendering(c2.id), false);
  } finally {
    db.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
});

test('Phase 4 mutable review flip, bulk-triage, feedback import, and preview proxy transcode', async () => {
  await withIsolatedApp('clipsmith-phase4-', async ({ base, db, tmpRoot }) => {
    const { ffmpeg } = await import('../../server/paths.js').then(m => m.resolveBinaries());
    assert.ok(ffmpeg, 'ffmpeg required for preview test');
    const srcPath = path.join(tmpRoot, 'tiny.mkv');
    const { runProcess } = await import('../../server/hermes.js');
    const gen = await runProcess(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:d=4',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', srcPath,
    ]);
    assert.equal(gen.code, 0);

    const b = createJobRecord(db, {
      source_type: 'file', stream_url: '', source_path: srcPath, title: 'Triage Job', target_count: 4,
    });
    updateJob(db, b.job.id, { status: 'done', current_stage: 'package', duration_sec: 4 });
    const [c1, c2, c3] = replaceClips(db, b.job.id, [
      { start_sec: 0, end_sec: 2, duration_sec: 2, start_label: '0:00', end_label: '0:02', hook: 'Clip Alpha', caption: 'c1', rationale: 'r', tags: ['clutch_play'], score: 90, base_score: 90, feedback_boost: 0, render_status: 'not_rendered' },
      { start_sec: 1, end_sec: 3, duration_sec: 2, start_label: '0:01', end_label: '0:03', hook: 'Clip Beta', caption: 'c2', rationale: 'r', tags: ['hot_take'], score: 75, base_score: 75, feedback_boost: 0, render_status: 'not_rendered' },
      { start_sec: 2, end_sec: 4, duration_sec: 2, start_label: '0:02', end_label: '0:04', hook: 'Clip Gamma', caption: 'c3', rationale: 'r', tags: ['tutorial_tip'], score: 50, base_score: 50, feedback_boost: 0, render_status: 'not_rendered' },
    ]);

    // 1) Mutable decision flip approved -> rejected applies corrective learning update
    await fetch(`${base}/api/clips`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: c1.id, status: 'approved' }) });
    const wAfterApprove = db.prepare('SELECT weight FROM hermes_memory WHERE tag = ?').get('clutch_play').weight;
    const flipRes = await (await fetch(`${base}/api/clips`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: c1.id, status: 'rejected', rejection_reason: 'Flip' }) })).json();
    assert.ok(flipRes.learningUpdates > 0, 'flipping approved -> rejected must trigger corrective feedback update');
    const wAfterFlip = db.prepare('SELECT weight FROM hermes_memory WHERE tag = ?').get('clutch_play').weight;
    assert.ok(wAfterFlip < wAfterApprove, 'reversing approval should decrease learned tag weight');

    // 2) Bulk triage rejects pending < 65 (c3) and approves top 1 (c2)
    const rejRes = await (await fetch(`${base}/api/clips/bulk-triage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ job_id: b.job.id, action: 'reject_below', min_score: 65 }),
    })).json();
    assert.equal(rejRes.changed, 1);
    const appRes = await (await fetch(`${base}/api/clips/bulk-triage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ job_id: b.job.id, action: 'approve_top_n', count: 1 }),
    })).json();
    assert.equal(appRes.changed, 1);

    // 3) Batch feedback metrics import
    const impRes = await (await fetch(`${base}/api/feedback/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ job_id: b.job.id, items: [{ hook: 'Clip Beta', decision: 'metrics', views: 25000, retention_pct: 74, ctr_pct: 8.5, viewer_rating: 5 }] }),
    })).json();
    assert.equal(impRes.imported, 1);
    assert.ok(impRes.updates > 0);

    // 4) On-demand preview proxy transcodes non-MP4 source window cleanly
    const prevRes = await fetch(`${base}/api/clips/${c2.id}/preview`);
    assert.equal(prevRes.status, 200);
    assert.equal(prevRes.headers.get('content-type'), 'video/mp4');
    const bytes = await prevRes.arrayBuffer();
    assert.ok(bytes.byteLength > 1000, 'Expected valid MP4 preview payload');
    assert.ok(c3.id);

    // 5) Retry endpoint accepts updated hermes_model / hermes_reasoning and validates invalid models
    const badRetry = await fetch(`${base}/api/jobs/${b.job.id}/retry`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage: 'score', hermes_model: '-invalid-flag' }),
    });
    assert.equal(badRetry.status, 400);

    const retryRes = await fetch(`${base}/api/jobs/${b.job.id}/retry`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage: 'score', hermes_model: 'nvidia/nemotron-3.5-lightning-30b-a3b', hermes_reasoning: 'high' }),
    });
    assert.equal(retryRes.status, 200);
    const retryBody = await retryRes.json();
    assert.equal(retryBody.fromStage, 'score');
    assert.equal(retryBody.hermes_model, 'nvidia/nemotron-3.5-lightning-30b-a3b');
    assert.equal(retryBody.hermes_reasoning, 'high');
    const refreshedJob = db.prepare('SELECT hermes_model, hermes_reasoning, status FROM jobs WHERE id = ?').get(b.job.id);
    assert.equal(refreshedJob.hermes_model, 'nvidia/nemotron-3.5-lightning-30b-a3b');
    assert.equal(refreshedJob.hermes_reasoning, 'high');
    assert.equal(refreshedJob.status, 'queued');
  });
});
