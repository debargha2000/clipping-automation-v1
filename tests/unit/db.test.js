import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  appendClips,
  closeDb,
  createDatabase,
  createJobRecord,
  findReusableSourceJob,
  getDb,
  getJobBundle,
  nextBatchIndex,
  replaceClips,
  replaceTranscript,
  updateJob,
  updateStage,
} from '../../server/db.js';
import {
  archiveRemovedClipFiles,
  auditJobStorageAndDrift,
  canonicalizeStreamUrl,
  reconcileJobStorage,
  recoverInterruptedJobs,
  selectClipsToRender,
} from '../../server/pipeline.js';

test('SQLite schema, job lifecycle, and crash recovery', () => {
  const db = createDatabase(':memory:');
  const bundle = createJobRecord(db, {
    source_type: 'file',
    stream_url: 'file://demo.mp4',
    source_path: 'C:\\tmp\\demo.mp4',
    title: 'Demo',
    preset: 'podcast',
    reframe_mode: 'blur_fit',
    target_count: 3,
  });

  assert.equal(bundle.stages.length, 7);
  assert.equal(bundle.job.status, 'queued');

  updateJob(db, bundle.job.id, { status: 'processing', current_stage: 'transcribe' });
  updateStage(db, bundle.job.id, 'ingest', { status: 'done' });
  updateStage(db, bundle.job.id, 'transcribe', { status: 'running', progress: 42 });

  recoverInterruptedJobs(db);
  const after = getJobBundle(db, bundle.job.id);
  assert.equal(after.job.status, 'paused');
  assert.equal(after.stages.find(s => s.key === 'transcribe').status, 'paused');
  assert.equal(after.stages.find(s => s.key === 'transcribe').progress, 42);
  assert.equal(after.stages.find(s => s.key === 'ingest').status, 'done');
  db.close();
  closeDb();
});

test('replaceClips preserves clip id and feedback for a matched window', () => {
  const db = createDatabase(':memory:');
  const bundle = createJobRecord(db, {
    source_type: 'file', stream_url: 'file://demo.mp4', source_path: 'C:\\tmp\\demo.mp4',
    title: 'Demo', preset: 'gaming', reframe_mode: 'blur_fit', target_count: 2,
  });
  const base = {
    hook: 'Original hook', caption: 'cap', rationale: 'why', tags: ['clutch_play'],
    score: 70, duration_sec: 20, start_sec: 10, end_sec: 30,
    start_label: '0:10', end_label: '0:30', thumbnail_concept: '',
  };
  const [first] = replaceClips(db, bundle.job.id, [base]);
  db.prepare(`
    INSERT INTO feedback (id, clip_id, job_id, decision, views, retention_pct, ctr_pct, viewer_rating, notes, tags_snapshot_json, hook_words, created_at)
    VALUES (?, ?, ?, 'approved', 1000, 80, 5, 5, 'great', '[]', 2, ?)
  `).run('fb-1', first.id, bundle.job.id, new Date().toISOString());

  const [second] = replaceClips(db, bundle.job.id, [{ ...base, hook: 'Refined hook', start_sec: 10.4 }]);
  assert.equal(second.id, first.id, 'matched window must keep its clip id');
  const fbCount = db.prepare('SELECT COUNT(*) AS c FROM feedback WHERE clip_id = ?').get(first.id).c;
  assert.equal(fbCount, 1, 'feedback must survive a re-score');
  db.close();
});

test('getDb with explicit path returns fresh connection and recoverInterruptedJobs resets rendering clips', () => {
  const a = getDb(':memory:');
  const b = getDb(':memory:');
  assert.notEqual(a, b);
  closeDb();

  const db = createDatabase(':memory:');
  const bundle = createJobRecord(db, {
    source_type: 'file', stream_url: 'file://demo.mp4', source_path: 'C:\\tmp\\demo.mp4',
    title: 'Demo', preset: 'gaming', reframe_mode: 'blur_fit', target_count: 2,
  });
  const [c1, c2] = replaceClips(db, bundle.job.id, [
    {
      hook: 'One', caption: 'c1', rationale: 'r', tags: ['clutch_play'],
      score: 70, duration_sec: 10, start_sec: 0, end_sec: 10,
      start_label: '0:00', end_label: '0:10', thumbnail_concept: '',
      render_status: 'rendering', render_path: null,
    },
    {
      hook: 'Two', caption: 'c2', rationale: 'r', tags: ['hot_take'],
      score: 65, duration_sec: 10, start_sec: 12, end_sec: 22,
      start_label: '0:12', end_label: '0:22', thumbnail_concept: '',
      render_status: 'rendering', render_path: 'C:\\tmp\\existing.mp4',
    },
  ]);

  recoverInterruptedJobs(db);
  const after = getJobBundle(db, bundle.job.id);
  assert.equal(after.clips.find(c => c.id === c1.id).render_status, 'not_rendered');
  assert.equal(after.clips.find(c => c.id === c2.id).render_status, 'rendered');
  db.close();
});

test('Multi-batch DB append, Top-N selection, URL canonicalization, and reusable source cache', () => {
  const db = createDatabase(':memory:');
  const sourceKey = canonicalizeStreamUrl('https://youtu.be/dQw4w9WgXcQ?si=abc123&t=42');
  assert.equal(sourceKey, canonicalizeStreamUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&feature=share'));
  assert.equal(sourceKey, 'yt:dQw4w9WgXcQ');

  const b = createJobRecord(db, {
    source_type: 'url',
    stream_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    source_key: sourceKey,
    title: 'Multi-batch test',
    preset: 'gaming',
    reframe_mode: 'blur_fit',
    discovery_mode: 'all_best',
    render_policy: 'top_n',
    render_top_n: 6,
    min_score: 55,
    target_count: 18,
  });
  const tmpCacheFile = path.join(os.tmpdir(), `clipsmith-cache-test-${Date.now()}.mp4`);
  fs.writeFileSync(tmpCacheFile, 'cache-probe');
  try {
    updateJob(db, b.job.id, { status: 'done', source_path: tmpCacheFile, duration_sec: 3000 });
    replaceTranscript(db, b.job.id, [{ start_sec: 0, end_sec: 5, text: 'Hello world' }]);

    const batch1 = Array.from({ length: 8 }, (_, idx) => ({
      hook: `Hook ${idx}`, caption: 'cap', rationale: 'why', tags: ['clutch_play'],
      score: 90 - idx, duration_sec: 15, start_sec: idx * 20, end_sec: idx * 20 + 15,
      start_label: '0:00', end_label: '0:15', thumbnail_concept: '',
    }));
    const inserted1 = replaceClips(db, b.job.id, batch1);
    assert.equal(nextBatchIndex(db, b.job.id), 2);
    const inserted2 = appendClips(db, b.job.id, [{ ...batch1[0], id: undefined, start_sec: 200, end_sec: 215 }], 2);
    assert.equal(nextBatchIndex(db, b.job.id), 3);
    assert.equal(inserted2[0].batch_index, 2);
    assert.equal(inserted2[0].render_status, 'not_rendered');

    assert.equal(selectClipsToRender(inserted1, { render_policy: 'top_n', render_top_n: 6 }).size, 6);
    assert.equal(selectClipsToRender(inserted1, { render_policy: 'on_demand', render_top_n: 6 }).size, 0);
    assert.equal(selectClipsToRender(inserted1, { render_policy: 'all', render_top_n: 6 }).size, inserted1.length);

    const spreadClips = [
      ...Array.from({ length: 12 }, (_, idx) => ({
        id: `early-${idx}`,
        start_sec: 30 + idx * 45,
        end_sec: 65 + idx * 45,
        score: 96 - idx * 0.3,
        rank_index: idx + 1,
      })),
      { id: 'mid-1', start_sec: 2200, end_sec: 2245, score: 86, rank_index: 13 },
      { id: 'mid-2', start_sec: 3100, end_sec: 3145, score: 85, rank_index: 14 },
      { id: 'late-1', start_sec: 4800, end_sec: 4845, score: 84, rank_index: 15 },
      { id: 'late-2', start_sec: 6200, end_sec: 6245, score: 83, rank_index: 16 },
    ];
    const pickedIds = selectClipsToRender(spreadClips, { render_policy: 'top_n', render_top_n: 6 });
    assert.equal(pickedIds.size, 6);
    assert.ok(pickedIds.has('early-0'));
    assert.ok([...pickedIds].some(id => id.startsWith('mid-') || id.startsWith('late-')));

    const b2 = createJobRecord(db, {
      source_type: 'url', stream_url: 'https://youtu.be/dQw4w9WgXcQ', source_key: sourceKey,
      title: 'Second job same URL', preset: 'podcast', reframe_mode: 'blur_fit', source_quality: '720', target_count: 4,
    });
    const reused = findReusableSourceJob(db, sourceKey, b2.job.id, { minHeight: 720 });
    assert.ok(reused);
    assert.equal(reused.id, b.job.id);

    const lowResJob = createJobRecord(db, {
      source_type: 'url', stream_url: 'https://youtu.be/dQw4w9WgXcQ', source_key: 'yt:lowres-test',
      title: '360p source', preset: 'gaming', reframe_mode: 'blur_fit', source_quality: '360', target_count: 4,
    });
    updateJob(db, lowResJob.job.id, { source_path: tmpCacheFile, video_height: 360 });
    const highResJob = createJobRecord(db, {
      source_type: 'url', stream_url: 'https://youtu.be/dQw4w9WgXcQ', source_key: 'yt:lowres-test',
      title: '1080p target', preset: 'gaming', reframe_mode: 'blur_fit', source_quality: '1080', target_count: 4,
    });
    assert.equal(findReusableSourceJob(db, 'yt:lowres-test', highResJob.job.id, { minHeight: 1080 }), null, 'Low-res cached download must not satisfy higher resolution request');
    assert.ok(findReusableSourceJob(db, 'yt:lowres-test', highResJob.job.id, { minHeight: 360 }), 'Same/lower resolution request may reuse cached download');
    assert.equal(reused.seg_count, 1);

    fs.unlinkSync(tmpCacheFile);
    assert.equal(findReusableSourceJob(db, sourceKey, b2.job.id), null);

    updateStage(db, b2.job.id, 'ingest', { status: 'done' });
    updateStage(db, b2.job.id, 'transcribe', { status: 'running', progress: 48 });
    const progBundle = getJobBundle(db, b2.job.id);
    assert.equal(progBundle.stages.find(s => s.key === 'ingest')?.progress, 100);
    assert.equal(progBundle.stages.find(s => s.key === 'transcribe')?.progress, 48);
    assert.equal(progBundle.job.progress_pct, 27);
  } finally {
    try { if (fs.existsSync(tmpCacheFile)) fs.unlinkSync(tmpCacheFile); } catch {}
    db.close();
  }
});

test('Workstream 2 drift repro: audit, adopt valid MP4s, repair missing files, archive orphans & replaceClips cleanup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-reconcile-'));
  const jobsDir = path.join(tmpDir, 'jobs');
  const db = createDatabase(':memory:');
  try {
    const b = createJobRecord(db, {
      source_type: 'file', stream_url: '', source_path: path.join(tmpDir, 'source.mp4'),
      title: 'Drift Job', preset: 'gaming', reframe_mode: 'blur_fit', target_count: 3,
    });
    fs.writeFileSync(path.join(tmpDir, 'source.mp4'), 'src-bytes');

    const jobDir = path.join(jobsDir, b.job.id);
    const clipsDir = path.join(jobDir, 'clips');
    const subsDir = path.join(jobDir, 'subs');
    fs.mkdirSync(clipsDir, { recursive: true });
    fs.mkdirSync(subsDir, { recursive: true });

    const [clipOk, clipMissing, clipAdoptable] = replaceClips(db, b.job.id, [
      { hook: 'Valid', caption: 'c', rationale: 'r', tags: ['moment'], score: 90, duration_sec: 10, start_sec: 0, end_sec: 10, start_label: '0:00', end_label: '0:10', render_status: 'rendered' },
      { hook: 'Missing', caption: 'c', rationale: 'r', tags: ['moment'], score: 88, duration_sec: 10, start_sec: 12, end_sec: 22, start_label: '0:12', end_label: '0:22', render_status: 'rendered' },
      { hook: 'AdoptMe', caption: 'c', rationale: 'r', tags: ['moment'], score: 85, duration_sec: 10, start_sec: 24, end_sec: 34, start_label: '0:24', end_label: '0:34', render_status: 'not_rendered' },
    ]);

    const okMp4 = path.join(clipsDir, `${clipOk.id}.mp4`);
    const missMp4 = path.join(clipsDir, `${clipMissing.id}.mp4`);
    const adoptMp4 = path.join(clipsDir, `${clipAdoptable.id}-1796000000000.mp4`);
    const orphanId = '11111111-1111-4111-8111-111111111111';
    const orphanMp4 = path.join(clipsDir, `${orphanId}.mp4`);
    const orphanAss = path.join(subsDir, `${orphanId}.ass`);
    const orphanSrt = path.join(subsDir, `${orphanId}.srt`);

    fs.writeFileSync(okMp4, 'valid-ok-bytes');
    fs.writeFileSync(adoptMp4, 'valid-adopt-bytes');
    fs.writeFileSync(orphanMp4, 'orphan-mp4-bytes');
    fs.writeFileSync(orphanAss, 'orphan-ass');
    fs.writeFileSync(orphanSrt, 'orphan-srt');

    db.prepare(`UPDATE clips SET render_path = ?, render_url = ? WHERE id = ?`).run(okMp4, `/media/jobs/${b.job.id}/clips/${clipOk.id}.mp4`, clipOk.id);
    db.prepare(`UPDATE clips SET render_path = ?, render_url = ? WHERE id = ?`).run(missMp4, `/media/jobs/${b.job.id}/clips/${clipMissing.id}.mp4`, clipMissing.id);

    const before = auditJobStorageAndDrift(db, b.job.id, { jobsDir });
    assert.equal(before.drift.adoptable.length, 1);
    assert.equal(before.drift.missingRendered.length, 1);
    assert.equal(before.drift.orphanMp4s.length, 1);
    assert.equal(before.drift.orphanSubs.length, 2);

    const rec = await reconcileJobStorage(db, b.job.id, {
      jobsDir,
      apply: true,
      verifyMedia: async p => ({ durationSec: 10, width: 1080, height: 1920, hasAudio: true, path: p }),
    });
    assert.equal(rec.adopted.length, 1);
    assert.equal(rec.repaired.length, 1);
    assert.equal(rec.archived.length, 3);
    assert.equal(fs.existsSync(orphanMp4), false);
    assert.ok(fs.existsSync(path.join(rec.archiveDir, 'clips', `${orphanId}.mp4`)));

    const bundleAfter = getJobBundle(db, b.job.id);
    assert.equal(bundleAfter.clips.find(c => c.id === clipAdoptable.id).render_status, 'rendered');
    assert.equal(bundleAfter.clips.find(c => c.id === clipAdoptable.id).render_path, adoptMp4);
    assert.equal(bundleAfter.clips.find(c => c.id === clipMissing.id).render_status, 'failed');
    assert.equal(rec.after.drift.adoptable.length, 0);
    assert.equal(rec.after.drift.missingRendered.length, 0);
    assert.equal(rec.after.drift.orphanMp4s.length, 0);
    assert.equal(rec.after.drift.orphanSubs.length, 0);

    // replaceClips must archive removed clip IDs after DB commit while leaving kept matched clip intact
    fs.writeFileSync(path.join(subsDir, `${clipOk.id}.ass`), 'kept-ass');
    fs.writeFileSync(path.join(subsDir, `${clipAdoptable.id}.ass`), 'removed-ass');
    const keptNext = [{ hook: 'Valid', caption: 'c2', rationale: 'r', tags: ['moment'], score: 91, duration_sec: 10, start_sec: 0, end_sec: 10, start_label: '0:00', end_label: '0:10', render_status: 'rendered', render_path: okMp4 }];
    replaceClips(db, b.job.id, keptNext, { jobsDir });
    assert.equal(fs.existsSync(okMp4), true);
    assert.equal(fs.existsSync(adoptMp4), false);
    assert.equal(fs.existsSync(path.join(subsDir, `${clipAdoptable.id}.ass`)), false);

    // Direct idempotent call to archiveRemovedClipFiles on an already-archived ID is a clean no-op
    const noopArch = archiveRemovedClipFiles(b.job.id, [clipAdoptable.id], { jobsDir });
    assert.equal(noopArch.archived.length, 0);
  } finally {
    db.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
});
