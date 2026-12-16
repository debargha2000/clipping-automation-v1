import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createDatabase,
  createJobRecord,
  findReusableSourceJob,
  getHermesOverview,
  insertPublishTargetsBatch,
  replaceClips,
  replaceTranscript,
  updateJob,
  updatePublishTarget,
  upsertSocialAccount,
} from '../../server/db.js';
import { updateClipRenderState } from '../../server/db/repositories.js';
import {
  computeMetricBaseline,
  recordClipFeedbackAndLearn,
} from '../../server/hermes/memory.js';
import { pruneStaleTempFiles } from '../../server/infra/storage-guard.js';
import { buildRenderCheckReport } from '../../server/pipeline/rendered-output-check.js';
import {
  downloadVodWithRecovery,
  reconcilePartialDownloadFormat,
} from '../../server/pipeline/stages/ingest-download.js';
import { recordPublishTargetMetrics } from '../../server/social/feedback.js';
import { executePublishTarget } from '../../server/social/queue.js';
import { storeAccountTokens } from '../../server/social/vault.js';
import { withIsolatedApp } from '../helpers/test-env.js';

test('Phase 1.1: findReusableSourceJob checks whisper_model, whisper_beam_size, and duration', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-p11-'));
  const db = createDatabase(':memory:');
  try {
    const mp4 = path.join(tmpDir, 'src.mp4');
    fs.writeFileSync(mp4, 'ok');
    const sourceKey = 'url:https://example.com/vod1';
    const j1 = createJobRecord(db, { source_type: 'url', stream_url: 'https://example.com/vod1', source_key: sourceKey, title: 'J1', preset: 'gaming', reframe_mode: 'blur_fit', target_count: 1 }).job;
    updateJob(db, j1.id, { source_path: mp4, duration_sec: 120, whisper_model: 'base', whisper_beam_size: 1 });
    replaceTranscript(db, j1.id, [{ start_sec: 1, end_sec: 5, text: 'hello world' }]);

    const j2 = createJobRecord(db, { source_type: 'url', stream_url: 'https://example.com/vod1', source_key: sourceKey, title: 'J2', preset: 'gaming', reframe_mode: 'blur_fit', target_count: 1 }).job;

    assert.ok(findReusableSourceJob(db, sourceKey, j2.id, { whisperModel: 'base', whisperBeamSize: 1, expectedDurationSec: 120 }));
    assert.equal(findReusableSourceJob(db, sourceKey, j2.id, { whisperModel: 'small', whisperBeamSize: 1, expectedDurationSec: 120 }), null);
    assert.equal(findReusableSourceJob(db, sourceKey, j2.id, { whisperModel: 'base', whisperBeamSize: 5, expectedDurationSec: 120 }), null);
    assert.equal(findReusableSourceJob(db, sourceKey, j2.id, { whisperModel: 'base', whisperBeamSize: 1, expectedDurationSec: 240 }), null);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 1.2: pruneStaleTempFiles protects paused jobs and ingest-download pauses cleanly on network stalls & clears mismatched .part', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-p12-'));
  try {
    const jobsDir = path.join(tmpDir, 'jobs');
    const pausedDir = path.join(jobsDir, 'paused-job-1');
    const doneDir = path.join(jobsDir, 'done-job-2');
    fs.mkdirSync(pausedDir, { recursive: true });
    fs.mkdirSync(doneDir, { recursive: true });

    const pausedPartial = path.join(pausedDir, 'transcript.json.partial.json');
    const donePartial = path.join(doneDir, 'transcript.json.partial.json');
    fs.writeFileSync(pausedPartial, '{"segments":[]}');
    fs.writeFileSync(donePartial, '{"segments":[]}');
    const oldMs = Date.now() - 72 * 3_600_000;
    fs.utimesSync(pausedPartial, oldMs / 1000, oldMs / 1000);
    fs.utimesSync(donePartial, oldMs / 1000, oldMs / 1000);

    const pruned = pruneStaleTempFiles(jobsDir, { maxAgeMs: 24 * 3_600_000, protectedJobIds: new Set(['paused-job-1']) });
    assert.equal(pruned.removedFiles, 1);
    assert.ok(fs.existsSync(pausedPartial), 'Paused job checkpoints must survive temp pruning');
    assert.ok(!fs.existsSync(donePartial));

    // Format mismatch must discard incompatible .part before resuming
    const dlDir = path.join(tmpDir, 'dl');
    fs.mkdirSync(dlDir, { recursive: true });
    const partPath = path.join(dlDir, 'source.mp4.part');
    fs.writeFileSync(partPath, 'partial-bytes');
    reconcilePartialDownloadFormat(dlDir, { streamUrl: 'https://example.com/v', maxHeight: 720, formatId: '136+140' });
    assert.ok(fs.existsSync(partPath));
    const mis = reconcilePartialDownloadFormat(dlDir, { streamUrl: 'https://example.com/v', maxHeight: 1080, formatId: '137+140' });
    assert.equal(mis.clearedMismatch, true);
    assert.ok(!fs.existsSync(partPath), 'Incompatible format change must clear stale .part');

    // Simulated persistent idle stall preserves .part and marks act.pauseRequested
    fs.writeFileSync(partPath, 'resume-bytes');
    const act = { pauseRequested: false, cancelled: false };
    let dlCalls = 0;
    const notes = [];
    await assert.rejects(() => downloadVodWithRecovery({
      ytdlp: 'yt-dlp',
      ffmpeg: null,
      streamUrl: 'https://example.com/v',
      jobDir: dlDir,
      srcSigPath: path.join(dlDir, 'source_signals.json'),
      maxHeight: 1080,
      maxFilesizeMb: 0,
      idleTimeoutMs: 120_000,
      jsRuntimeArgs: [],
      act,
      registerChild: () => {},
      report: (_pct, note) => notes.push(note),
      retryWaitMs: 1,
      runCmd: async (_bin, args) => {
        if (args.includes('--dump-single-json')) return { code: 0, stdout: JSON.stringify({ format_id: '137+140', is_live: false }), stderr: '' };
        dlCalls++;
        throw new Error('Process produced no output for 120s (idle timeout)');
      },
    }), /Waiting for network/);
    assert.equal(dlCalls, 3);
    assert.equal(act.pauseRequested, true);
    assert.ok(fs.existsSync(partPath), 'Idle stall pause must preserve .part');
    assert.ok(notes.some(n => n.includes('Waiting for network')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 1.3: Instagram media_publish dropped response reconciles via container_id without duplicate creation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-p13-'));
  const prevEnv = {
    CLIPSMITH_SOCIAL_KEY: process.env.CLIPSMITH_SOCIAL_KEY,
    META_GRAPH_BASE: process.env.META_GRAPH_BASE,
    CLIPSMITH_S3_ENDPOINT: process.env.CLIPSMITH_S3_ENDPOINT,
    CLIPSMITH_S3_BUCKET: process.env.CLIPSMITH_S3_BUCKET,
    CLIPSMITH_S3_ACCESS_KEY_ID: process.env.CLIPSMITH_S3_ACCESS_KEY_ID,
    CLIPSMITH_S3_SECRET_ACCESS_KEY: process.env.CLIPSMITH_S3_SECRET_ACCESS_KEY,
    CLIPSMITH_S3_PUBLIC_BASE_URL: process.env.CLIPSMITH_S3_PUBLIC_BASE_URL,
  };
  let igMediaCreateCalls = 0;
  let recentMediaPayload = { data: [] };

  const srv = http.createServer((req, res) => {
    const u = req.url || '';
    if (u.startsWith('/bucket/')) {
      if (req.method === 'HEAD') { res.setHeader('Content-Length', '2'); res.statusCode = 200; return res.end(); }
      if (req.method === 'PUT' || req.method === 'DELETE') { res.statusCode = 200; return res.end(); }
    }
    res.setHeader('Content-Type', 'application/json');
    if (u.endsWith('/media') && req.method === 'POST') {
      igMediaCreateCalls++;
      return res.end(JSON.stringify({ id: 'cont_dup_guard' }));
    }
    if (u.startsWith('/ig_acc_1/media?')) return res.end(JSON.stringify(recentMediaPayload));
    if (u.startsWith('/cont_published_1?')) return res.end(JSON.stringify({ id: 'cont_published_1', status_code: 'PUBLISHED' }));
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const db = createDatabase(':memory:');
  try {
    process.env.CLIPSMITH_SOCIAL_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.META_GRAPH_BASE = base;
    process.env.CLIPSMITH_S3_ENDPOINT = base;
    process.env.CLIPSMITH_S3_BUCKET = 'bucket';
    process.env.CLIPSMITH_S3_ACCESS_KEY_ID = 'ak';
    process.env.CLIPSMITH_S3_SECRET_ACCESS_KEY = 'sk';
    process.env.CLIPSMITH_S3_PUBLIC_BASE_URL = `${base}/bucket`;

    const mp4 = path.join(tmpDir, 'ig.mp4');
    fs.writeFileSync(mp4, 'ok');
    const job = createJobRecord(db, { source_type: 'file', stream_url: '', source_path: mp4, title: 'IG Rec', preset: 'gaming', reframe_mode: 'blur_fit', target_count: 1 }).job;
    const [clip] = replaceClips(db, job.id, [{ start_sec: 0, end_sec: 5, duration_sec: 5, start_label: '0:00', end_label: '0:05', hook: 'H', caption: 'C', rationale: 'R', tags: ['reaction'], score: 90, base_score: 90, feedback_boost: 0, render_status: 'rendered', render_path: mp4 }]);
    const ig = upsertSocialAccount(db, { platform: 'instagram', external_id: 'ig_acc_1', handle: '@igrec' });
    storeAccountTokens(db, ig.id, { accessToken: 'tok_ig', expiresAt: new Date(Date.now() + 3600_000).toISOString() });

    const [tAmbig] = insertPublishTargetsBatch(db, [
      { job_id: job.id, clip_id: clip.id, account_id: ig.id, platform: 'instagram', rendered_title: 'T', rendered_caption: 'Unique Ambiguous IG Caption', caption_hash: 'hc_amb' },
    ]);
    updatePublishTarget(db, tAmbig.id, { options_json: { container_id: 'cont_published_1', publish_attempted: true } });

    // No match in /media -> must pause as RECONCILIATION_REQUIRED instead of creating duplicate container
    const resPaused = await executePublishTarget(db, tAmbig.id);
    assert.equal(resPaused.status, 'paused');
    assert.equal(resPaused.last_error_code, 'RECONCILIATION_REQUIRED');
    assert.equal(igMediaCreateCalls, 0);

    // Caption match in /media -> auto-dedupes to published cleanly
    recentMediaPayload = { data: [{ id: 'ig_recovered_media', caption: 'Unique Ambiguous IG Caption', permalink: 'https://instagram.com/reel/ig_recovered_media' }] };
    updatePublishTarget(db, tAmbig.id, { status: 'scheduled', last_error_code: null });
    const resDeduped = await executePublishTarget(db, tAmbig.id);
    assert.equal(resDeduped.status, 'published');
    assert.equal(resDeduped.remote_id, 'ig_recovered_media');
    assert.equal(igMediaCreateCalls, 0);
  } finally {
    db.close();
    await new Promise(r => srv.close(r));
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 1.4 & 1.5: Hermes snapshots/rollback, cohort baseline normalization, and render fallback telemetry', async () => {
  await withIsolatedApp('clipsmith-p145-', async ({ tmpRoot, base, db }) => {
    const mp4 = path.join(tmpRoot, 'clip.mp4');
    fs.writeFileSync(mp4, 'mp4bytes');
    const job = createJobRecord(db, { source_type: 'file', stream_url: '', source_path: mp4, title: 'P145', preset: 'gaming', reframe_mode: 'blur_fit', target_count: 1 }).job;
    const [clip, cA, cB, cC] = replaceClips(db, job.id, [
      { start_sec: 0, end_sec: 10, duration_sec: 10, start_label: '0:00', end_label: '0:10', hook: 'Insane Play', caption: 'Cap', rationale: 'R', tags: ['clutch_play'], score: 90, base_score: 90, feedback_boost: 0, render_status: 'rendered', render_path: mp4 },
      { start_sec: 12, end_sec: 17, duration_sec: 5, start_label: '0:12', end_label: '0:17', hook: 'H0', caption: 'C', rationale: 'R', tags: ['clutch_play'], score: 80, base_score: 80, feedback_boost: 0 },
      { start_sec: 20, end_sec: 25, duration_sec: 5, start_label: '0:20', end_label: '0:25', hook: 'H1', caption: 'C', rationale: 'R', tags: ['clutch_play'], score: 80, base_score: 80, feedback_boost: 0 },
      { start_sec: 30, end_sec: 35, duration_sec: 5, start_label: '0:30', end_label: '0:35', hook: 'H2', caption: 'C', rationale: 'R', tags: ['clutch_play'], score: 80, base_score: 80, feedback_boost: 0 },
    ]).map(c => ({ ...c, job_id: job.id }));

    const beforeW = db.prepare('SELECT weight FROM hermes_memory WHERE tag = ?').get('clutch_play').weight;
    recordClipFeedbackAndLearn(db, clip, { decision: 'approved', notes: 'Great clip' });
    const afterW = db.prepare('SELECT weight FROM hermes_memory WHERE tag = ?').get('clutch_play').weight;
    assert.ok(afterW > beforeW);

    const overview = getHermesOverview(db);
    assert.ok(overview.snapshots.length >= 1);
    const snapId = overview.snapshots[0].id;

    // HTTP rollback restores exact initial weight and creates pre_rollback snapshot
    const rbRes = await fetch(`${base}/api/hermes/rollback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ snapshot_id: snapId }),
    });
    assert.equal(rbRes.status, 200);
    const restoredW = db.prepare('SELECT weight FROM hermes_memory WHERE tag = ?').get('clutch_play').weight;
    assert.equal(restoredW, beforeW);

    // Cohort baseline adapts to account median when >= 3 samples exist
    const yt = upsertSocialAccount(db, { platform: 'youtube', external_id: 'yt_med_1', handle: '@med1' });
    const cohortClips = [cA, cB, cC];
    for (let i = 0; i < 3; i++) {
      const [tgt] = insertPublishTargetsBatch(db, [{ job_id: job.id, clip_id: cohortClips[i].id, account_id: yt.id, platform: 'youtube', rendered_title: `H${i}`, rendered_caption: `Cap${i}`, caption_hash: `mh${i}` }]);
      recordPublishTargetMetrics(db, { targetId: tgt.id, views: (i + 1) * 10_000 });
    }
    assert.equal(computeMetricBaseline(db, { accountId: yt.id, platform: 'youtube' }), 20_000);

    // Phase 1.5 render_check stores encoderUsed and fallbackWarnings cleanly
    const rc = buildRenderCheckReport(
      { meta: { width: 1080, height: 1920, durationSec: 10, hasAudio: true }, syncChecked: true, quality: { warnings: [] } },
      { checksum: 'abc', bytes: 100, encoderUsed: 'libx264', fallbackWarnings: ['Fell back from GPU (h264_nvenc) to CPU (libx264) for clip compatibility.'] }
    );
    updateClipRenderState(db, clip.id, { render_check: rc });
    const jobRes = await (await fetch(`${base}/api/jobs/${job.id}`)).json();
    const fetched = jobRes.clips.find(c => c.id === clip.id);
    assert.equal(fetched.render_check.encoderUsed, 'libx264');
    assert.ok(fetched.render_check.qualityWarnings.some(w => w.includes('Fell back from GPU')));
  });
});
