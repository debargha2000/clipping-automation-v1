import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  closeDb,
  createDatabase,
  createJobRecord,
  findReusableSourceJob,
  getDb,
  insertPublishTargetsBatch,
  replaceClips,
  replaceTranscript,
  updateJob,
  updatePublishTarget,
  upsertSocialAccount,
} from '../../server/db.js';
import { dedupeRankedWindows } from '../../server/hermes/transcript.js';
import { summarizeScoringByGroup } from '../../server/infra/scoring-benchmark.js';
import { pruneStaleTempFiles } from '../../server/infra/storage-guard.js';
import { recoverInterruptedJobs } from '../../server/pipeline/queue.js';
import { executePublishTarget } from '../../server/social/queue.js';
import { computeAccountQuotaSnapshot } from '../../server/social/scheduler-quota.js';
import { computeClipRevisionHash } from '../../server/social/templates.js';
import { withIsolatedApp } from '../helpers/test-env.js';

test('Phase 2: approval freshness binding, quota provenance, and redacted diagnostics export', async () => {
  await withIsolatedApp('clipsmith-p2-', async ({ tmpRoot, base, db }) => {
    const mp4 = path.join(tmpRoot, 'clip.mp4');
    fs.writeFileSync(mp4, 'mp4data');
    const job = createJobRecord(db, {
      source_type: 'url',
      stream_url: 'https://example.com/vod?token=supersecret123',
      source_path: mp4,
      title: 'Diag Job',
      preset: 'gaming',
      reframe_mode: 'blur_fit',
      authorized: true,
      target_count: 1,
    }).job;
    updateJob(db, job.id, { source_path: mp4 });
    const [clip] = replaceClips(db, job.id, [{
      start_sec: 0, end_sec: 8, duration_sec: 8, start_label: '0:00', end_label: '0:08',
      hook: 'Original Hook', caption: 'Original Caption', rationale: 'R', tags: ['clutch_play'],
      score: 91, base_score: 91, feedback_boost: 0, render_status: 'rendered', render_path: mp4,
    }]);

    const yt = upsertSocialAccount(db, { platform: 'youtube', external_id: 'UC_P2', handle: '@p2' });
    const quota = computeAccountQuotaSnapshot(db, yt);
    assert.equal(quota.quotaSource, 'configured_safety_cap');
    assert.ok(quota.quotaSourceLabel.includes('Configured safety cap'));

    // Queue target stores clip_revision_hash; later clip mutation or rejection triggers APPROVAL_STALE
    const [tgt] = insertPublishTargetsBatch(db, [{
      job_id: job.id,
      clip_id: clip.id,
      account_id: yt.id,
      platform: 'youtube',
      rendered_title: 'Original Hook',
      rendered_caption: 'Original Caption',
      caption_hash: 'h_orig',
      clip_revision_hash: computeClipRevisionHash(clip),
    }]);
    updatePublishTarget(db, tgt.id, { public_media_url: 'https://r2.example.com/c.mp4?X-Amz-Signature=deadbeefsecret', last_error: 'Bearer liveTokSecret' });

    db.prepare('UPDATE clips SET status = ? WHERE id = ?').run('rejected', clip.id);
    const staleRejected = await executePublishTarget(db, tgt.id);
    assert.equal(staleRejected.status, 'paused');
    assert.equal(staleRejected.last_error_code, 'APPROVAL_STALE');

    db.prepare('UPDATE clips SET status = ?, hook = ? WHERE id = ?').run('approved', 'Edited Hook After Queue', clip.id);
    updatePublishTarget(db, tgt.id, { status: 'scheduled', last_error_code: null });
    const staleEdited = await executePublishTarget(db, tgt.id);
    assert.equal(staleEdited.status, 'paused');
    assert.equal(staleEdited.last_error_code, 'APPROVAL_STALE');

    // Redacted diagnostic JSON downloads omit secrets and signatures
    const sysRes = await fetch(`${base}/api/diagnostics`);
    assert.equal(sysRes.status, 200);
    assert.ok((sysRes.headers.get('content-disposition') || '').includes('clipsmith-system-diagnostics.json'));

    const jobDiagRes = await fetch(`${base}/api/jobs/${job.id}/diagnostics`);
    assert.equal(jobDiagRes.status, 200);
    const diagTxt = await jobDiagRes.text();
    assert.ok(!diagTxt.includes('supersecret123') && !diagTxt.includes('deadbeefsecret') && !diagTxt.includes('liveTokSecret'));
  });
});

test('Phase 3: custom vocabulary/language provenance, semantic duplicate suppression, and benchmark grouping', async () => {
  await withIsolatedApp('clipsmith-p3-', async ({ tmpRoot, base, db }) => {
    const mp4 = path.join(tmpRoot, 'v.mp4');
    fs.writeFileSync(mp4, 'ok');
    const created = await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_type: 'url',
        stream_url: 'https://example.com/multi-lang-vod',
        title: 'Multi Lang',
        preset: 'podcast',
        reframe_mode: 'dynamic_crop',
        authorized: true,
        source_language: 'hi',
        vocabulary_prompt: 'ClipSmith, Debargha, Valorant',
      }),
    });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    updateJob(db, id, { source_path: mp4, whisper_model: 'base', whisper_beam_size: 1 });
    replaceTranscript(db, id, [{ start_sec: 0, end_sec: 4, text: 'Welcome Debargha' }]);

    const job2 = createJobRecord(db, {
      source_type: 'url',
      stream_url: 'https://example.com/multi-lang-vod',
      source_key: 'url:https://example.com/multi-lang-vod',
      title: 'Same URL diff vocab',
      preset: 'podcast',
      reframe_mode: 'dynamic_crop',
      target_count: 2,
    }).job;

    const srcKey = db.prepare('SELECT source_key FROM jobs WHERE id = ?').get(id).source_key;
    assert.ok(findReusableSourceJob(db, srcKey, job2.id, {
      whisperModel: 'base', whisperBeamSize: 1, vocabularyPrompt: 'ClipSmith, Debargha, Valorant', sourceLanguage: 'hi',
    }));
    assert.equal(findReusableSourceJob(db, srcKey, job2.id, {
      whisperModel: 'base', whisperBeamSize: 1, vocabularyPrompt: 'Different Terms', sourceLanguage: 'hi',
    }), null);
    assert.equal(findReusableSourceJob(db, srcKey, job2.id, {
      whisperModel: 'base', whisperBeamSize: 1, vocabularyPrompt: 'ClipSmith, Debargha, Valorant', sourceLanguage: 'en',
    }), null);

    // Semantic topic deduplication skips near-identical hooks close in timeline
    const deduped = dedupeRankedWindows([
      { start_sec: 10, end_sec: 22, score: 95, hook: 'Unbelievable Valorant clutch winning round', excerpt: 'clutch winning final round' },
      { start_sec: 40, end_sec: 52, score: 92, hook: 'Unbelievable Valorant clutch winning round!', excerpt: 'clutch winning final round again' },
      { start_sec: 80, end_sec: 95, score: 88, hook: 'Funny setup surprise reveal moment', excerpt: 'completely different topic joke' },
    ], { count: 2, minGap: 6, allowNearDuplicates: false, durationSec: 120 });
    assert.equal(deduped.length, 2);
    assert.equal(deduped[1].start_sec, 80);

    // Benchmark grouping by preset and language
    const summary = summarizeScoringByGroup([
      { preset: 'gaming', language: 'en', selection: { precision: 0.8, recall: 0.6, f1: 0.68 } },
      { preset: 'podcast', language: 'hi', selection: { precision: 1.0, recall: 0.5, f1: 0.66 } },
    ], 'language');
    assert.equal(summary.length, 2);
    assert.equal(summary.find(s => s.language === 'hi').meanPrecision, 1);
  });
});

test('Phase 4: SIGKILL child crash mid-stage cleanly recovers DB state and preserves active .partial checkpoints', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-p4-crash-'));
  const prevDataDir = process.env.CLIPSMITH_DATA_DIR;
  process.env.CLIPSMITH_DATA_DIR = tmpRoot;
  const dbPath = path.join(tmpRoot, 'clipsmith.db');
  try {
    const dbInit = createDatabase(dbPath);
    const job = createJobRecord(dbInit, {
      source_type: 'file', stream_url: 'file://crash.mp4', title: 'Crash Child', preset: 'gaming', reframe_mode: 'blur_fit', target_count: 1,
    }).job;
    const [clip] = replaceClips(dbInit, job.id, [{
      start_sec: 0, end_sec: 6, duration_sec: 6, start_label: '0:00', end_label: '0:06',
      hook: 'Crash Hook', caption: 'Cap', rationale: 'R', tags: ['clutch_play'], score: 90, base_score: 90, feedback_boost: 0,
      render_status: 'rendering',
    }]);
    closeDb();

    // Child enters processing & creates partial temp artifacts then stalls until SIGKILL
    const childCode = `
      import fs from 'node:fs';
      import path from 'node:path';
      import { getDb, updateJob, updateStage } from './server/db.js';
      const db = getDb(${JSON.stringify(dbPath)});
      const jobId = ${JSON.stringify(job.id)};
      const jobDir = path.join(${JSON.stringify(tmpRoot)}, 'jobs', jobId);
      fs.mkdirSync(jobDir, { recursive: true });
      fs.writeFileSync(path.join(jobDir, 'transcript.json.partial.json'), '{"segments":[{"start":0,"end":2,"text":"live"}]}');
      updateJob(db, jobId, { status: 'processing', current_stage: 'transcribe' });
      updateStage(db, jobId, 'transcribe', { status: 'running', progress: 44 });
      console.log('READY');
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', childCode], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((resolve, reject) => {
      child.stdout.on('data', d => { if (String(d).includes('READY')) resolve(); });
      child.once('exit', code => reject(new Error(`Child exited unexpectedly (${code})`)));
    });
    child.kill('SIGKILL');
    await new Promise(resolve => child.once('exit', resolve));

    const db = getDb(dbPath);
    recoverInterruptedJobs(db);
    const recoveredJob = db.prepare('SELECT status, current_stage FROM jobs WHERE id = ?').get(job.id);
    const recoveredClip = db.prepare('SELECT render_status FROM clips WHERE id = ?').get(clip.id);
    assert.equal(recoveredJob.status, 'paused');
    assert.equal(recoveredClip.render_status, 'not_rendered');

    const oldMs = Date.now() - 48 * 3_600_000;
    const partialPath = path.join(tmpRoot, 'jobs', job.id, 'transcript.json.partial.json');
    fs.utimesSync(partialPath, oldMs / 1000, oldMs / 1000);
    const protectedIds = new Set(db.prepare("SELECT id FROM jobs WHERE status IN ('queued', 'processing', 'paused')").all().map(r => r.id));
    pruneStaleTempFiles(path.join(tmpRoot, 'jobs'), { maxAgeMs: 24 * 3_600_000, protectedJobIds: protectedIds });
    assert.ok(fs.existsSync(partialPath), 'Recovered paused job partial transcript must survive temp cleanup');
  } finally {
    closeDb();
    if (prevDataDir === undefined) delete process.env.CLIPSMITH_DATA_DIR;
    else process.env.CLIPSMITH_DATA_DIR = prevDataDir;
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
