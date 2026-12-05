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
import { canonicalizeStreamUrl, recoverInterruptedJobs, selectClipsToRender } from '../../server/pipeline.js';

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
  updateStage(db, bundle.job.id, 'transcribe', { status: 'running' });

  recoverInterruptedJobs(db);
  const after = getJobBundle(db, bundle.job.id);
  assert.equal(after.job.status, 'failed');
  assert.equal(after.stages.find(s => s.key === 'transcribe').status, 'failed');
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
  assert.equal(after.clips.find(c => c.id === c1.id).render_status, 'failed');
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

    const b2 = createJobRecord(db, {
      source_type: 'url', stream_url: 'https://youtu.be/dQw4w9WgXcQ', source_key: sourceKey,
      title: 'Second job same URL', preset: 'podcast', reframe_mode: 'blur_fit', target_count: 4,
    });
    const reused = findReusableSourceJob(db, sourceKey, b2.job.id);
    assert.ok(reused);
    assert.equal(reused.id, b.job.id);
    assert.equal(reused.seg_count, 1);

    fs.unlinkSync(tmpCacheFile);
    assert.equal(findReusableSourceJob(db, sourceKey, b2.job.id), null);
  } finally {
    try { if (fs.existsSync(tmpCacheFile)) fs.unlinkSync(tmpCacheFile); } catch {}
    db.close();
  }
});
