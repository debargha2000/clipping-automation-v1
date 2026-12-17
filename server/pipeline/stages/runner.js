import fs from 'node:fs';
import path from 'node:path';
import { STAGE_KEYS } from '../../db/constants.js';
import { getJobBundle, updateJob, updateStage } from '../../db/repositories.js';
import { emitDomainEvent } from '../../infra/events.js';
import { killProcessTree, removeFileSafeSync } from '../../infra/process.js';
import { runPluginHook } from '../../plugins/manager.js';
import { ensureDataDirs } from '../../paths.js';
import { prepareClipSubtitles } from '../media.js';
import { setPipelineExecutor } from '../queue.js';
import { persistUnexpectedPipelineFailure } from '../runner-errors.js';
import { executeIngestStage } from './ingest.js';
import { executeRenderStage } from './render.js';
import { executeScoreStage } from './score.js';
import { executeTranscribeStage } from './transcribe.js';

export async function runJobPipeline(db, jobId, { fromStage = null, resume = false, active = null } = {}) {
  const act = active || { child: null, children: new Set(), cancelled: false, pauseRequested: false };
  const checkAbort = () => {
    if (act.cancelled) throw new Error('Cancelled by user');
    if (act.pauseRequested) throw new Error('Paused by user');
  };
  const registerChild = child => {
    act.child = child;
    if (!child) return;
    if (act.cancelled || act.pauseRequested) return killProcessTree(child);
    act.children?.add(child);
    child.once?.('close', () => act.children?.delete(child));
  };
  const { jobsDir } = ensureDataDirs();
  const jobDir = path.join(jobsDir, jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const bundle = getJobBundle(db, jobId, { includeClips: false, includeTranscript: false, includeRuns: false });
  if (!bundle) return;
  const { stages } = bundle;
  const startIdx = fromStage && STAGE_KEYS.includes(fromStage) ? STAGE_KEYS.indexOf(fromStage) : 0;

  for (let i = startIdx; i < STAGE_KEYS.length; i++) {
    const k = STAGE_KEYS[i];
    const st = stages.find(s => s.key === k);
    if (resume && st?.status === 'done') continue;
    if (resume && i === startIdx && (st?.status === 'paused' || st?.status === 'running')) {
      updateStage(db, jobId, k, { status: 'queued', error: null, finished_at: null });
      continue;
    }
    updateStage(db, jobId, k, { status: 'queued', progress: 0, error: null, started_at: null, finished_at: null });
  }
  updateJob(db, jobId, { status: 'processing', current_stage: STAGE_KEYS[startIdx], error_message: null });

  const runStage = async (key, fn) => {
    checkAbort();
    const idx = STAGE_KEYS.indexOf(key);
    const existingStage = stages.find(s => s.key === key);
    if (idx < startIdx) {
      if (existingStage?.status === 'done') return;
      throw new Error(`Cannot skip prerequisite stage "${key}" (status: ${existingStage?.status || 'unknown'}). Retry from "${key}" instead.`);
    }
    if (resume && existingStage?.status === 'done') return;
    updateJob(db, jobId, { current_stage: key });
    const keepProgress = resume && existingStage && (existingStage.status === 'paused' || existingStage.status === 'running') && Number(existingStage.progress || 0) > 2;
    updateStage(db, jobId, key, {
      status: 'running',
      progress: keepProgress ? Number(existingStage.progress) : 2,
      error: null,
      started_at: keepProgress && existingStage.started_at ? existingStage.started_at : new Date().toISOString(),
      finished_at: null,
    });
    emitDomainEvent('job:stage:started', { job_id: jobId, stage: key, resume: keepProgress });
    try {
      const note = await fn();
      checkAbort();
      updateStage(db, jobId, key, { status: 'done', progress: 100, note: note || existingStage?.note || '', finished_at: new Date().toISOString() });
      emitDomainEvent('job:stage:completed', { job_id: jobId, stage: key, note: note || '' });
    } catch (err) {
      const paused = Boolean(act.pauseRequested) && !act.cancelled;
      const cancelled = Boolean(act.cancelled);
      if (paused) {
        const latestStage = getJobBundle(db, jobId, { includeClips: false, includeTranscript: false, includeRuns: false })?.stages?.find(s => s.key === key);
        const rawNote = String(latestStage?.note || existingStage?.note || '').replace(/\s*\(paused\)\s*$/i, '');
        updateStage(db, jobId, key, {
          status: 'paused', error: null, finished_at: new Date().toISOString(),
          note: rawNote ? `${rawNote} (paused)` : 'Paused by user — click Play to resume.',
        });
        updateJob(db, jobId, { status: 'paused', current_stage: key, error_message: null });
        emitDomainEvent('job:stage:paused', { job_id: jobId, stage: key });
        throw err;
      }
      const msg = cancelled ? 'Cancelled by user' : (err?.message || String(err));
      updateStage(db, jobId, key, { status: 'failed', error: msg, note: msg, finished_at: new Date().toISOString() });
      updateJob(db, jobId, { status: cancelled ? 'cancelled' : 'failed', current_stage: key, error_message: cancelled ? 'Cancelled by user.' : `${key} failed: ${msg}` });
      emitDomainEvent('job:stage:failed', { job_id: jobId, stage: key, cancelled, error: msg });
      throw err;
    }
  };

  try {
    await runStage('ingest', async () => {
      await runPluginHook('pre_ingest', { db, jobId, jobDir });
      return executeIngestStage({
        db, jobId, jobsDir, jobDir, fromStage, resume, act, registerChild,
        onProgress: info => updateStage(db, jobId, 'ingest', info),
      });
    });

    const currentJob = getJobBundle(db, jobId, { includeClips: false, includeTranscript: false, includeRuns: false }).job;
    const sourcePath = currentJob.source_path;
    let audioPeaks = [];

    await runStage('transcribe', async () => {
      const out = await executeTranscribeStage({
        db, jobId, jobsDir, jobDir, sourcePath,
        wavPath: path.join(jobDir, 'audio.wav'),
        transcriptJsonPath: path.join(jobDir, 'transcript.json'),
        fromStage, resume, act, registerChild,
      });
      await runPluginHook('post_transcribe', { db, jobId, jobDir, wavPath: path.join(jobDir, 'audio.wav'), transcriptJsonPath: path.join(jobDir, 'transcript.json') });
      audioPeaks = out.audioPeaks;
      return out.note;
    });

    const afterTranscribe = getJobBundle(db, jobId, { includeRuns: false });
    await runStage('score', async () => {
      const hooked = await runPluginHook('pre_score', {
        db, jobId, jobDir, job: afterTranscribe.job, segments: afterTranscribe.transcript, audioPeaks,
      });
      return executeScoreStage({
        db, jobId, jobDir, job: hooked.job || afterTranscribe.job, segments: hooked.segments || afterTranscribe.transcript, audioPeaks: hooked.audioPeaks || audioPeaks, resume,
        checkAbort: () => Boolean(act.pauseRequested || act.cancelled),
        registerChild,
      });
    });

    await runStage('cut', async () => {
      const { clips, job: latestJob } = getJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
      if (clips.length === 0) return 'No clips exceeded quality threshold (0 cut windows).';
      updateStage(db, jobId, 'cut', { progress: 45, note: `Validating ${clips.length} cut windows…` });
      const dur = Number(latestJob.duration_sec || 0);
      for (const c of clips) {
        if (!Number.isFinite(Number(c.start_sec)) || !Number.isFinite(Number(c.end_sec)) ||
            c.start_sec < 0 || c.end_sec > dur + 0.25 || c.end_sec <= c.start_sec) {
          throw new Error(`Invalid cut window [${c.start_sec}, ${c.end_sec}] for source duration ${dur}`);
        }
      }
      return `Verified ${clips.length} distinct cut intervals inside [0, ${dur.toFixed(1)}s].`;
    });

    await runStage('edit', async () => {
      const { clips, transcript, job: latestJob } = getJobBundle(db, jobId, { includeRuns: false });
      if (clips.length === 0) return 'Skipped captions (0 clips above threshold).';
      updateStage(db, jobId, 'edit', { progress: 35, note: `Building ASS & SRT subtitles for ${clips.length} clips…` });
      const count = prepareClipSubtitles(db, jobId, clips, transcript, {
        subtitleStyle: latestJob.subtitle_style || 'karaoke',
        showHookBanner: latestJob.show_hook_banner !== false,
      });
      return `Generated ASS & SRT synchronized captions for ${count} clips (${latestJob.subtitle_style || 'karaoke'}).`;
    });

    await runStage('render', () => executeRenderStage({ db, jobId, jobDir, sourcePath, act, registerChild }));

    await runStage('package', async () => {
      updateStage(db, jobId, 'package', { progress: 50, note: 'Finalizing clip manifest & ZIP package…' });
      const { clips, job: latestJob } = getJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
      const ready = clips.filter(c => c.render_status === 'rendered').length;
      const failed = clips.filter(c => c.render_status === 'failed').length;
      const onDemand = clips.filter(c => c.render_status === 'not_rendered').length;
      let autoPrunedNote = '';
      if (latestJob.auto_delete_source && latestJob.source_type === 'url' && latestJob.source_path && failed === 0 && ready > 0) {
        const shared = db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE source_path = ? AND id != ?').get(latestJob.source_path, jobId).n;
        if (shared === 0 && fs.existsSync(latestJob.source_path) && removeFileSafeSync(latestJob.source_path)) {
          updateJob(db, jobId, { source_path: null });
          autoPrunedNote = ' (auto-deleted source download)';
        }
      }
      updateJob(db, jobId, { status: 'done', current_stage: 'package', clips_generated: clips.length, progress_pct: 100, error_message: null });
      emitDomainEvent('job:completed', { job_id: jobId, clips_generated: clips.length, ready, on_demand: onDemand });
      if (clips.length === 0) return `No strong peaks met score >= ${latestJob.min_score ?? 55}. Lower min score or generate a fixed batch.`;
      return `Packaged ${clips.length} peak reels (${ready} rendered MP4s${onDemand ? `, ${onDemand} ready on-demand` : ''})${autoPrunedNote}.`;
    });
  } catch (err) {
    persistUnexpectedPipelineFailure(db, jobId, err, act);
  }
}

setPipelineExecutor(runJobPipeline);
