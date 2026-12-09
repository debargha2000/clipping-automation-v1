import fs from 'node:fs';
import path from 'node:path';
import {
  appendClips,
  getClipById,
  getJobBundle,
  listFeedbackEntries,
  listHermesMemory,
  nextBatchIndex,
  recordHermesRun,
  updateClipRenderState,
} from '../../db/repositories.js';
import { selectClipsWithHermes } from '../../hermes/cli.js';
import { ensureDataDirs } from '../../paths.js';
import { prepareClipSubtitles } from '../media.js';
import { ACTIVE_CLIP_RENDERS, isJobActive } from '../queue.js';
import { renderAndPromoteClip } from './render-clip.js';
import { resolveMultimodalSignalsForJob } from './signal-cache.js';

export async function renderClipById(db, clipId) {
  if (ACTIVE_CLIP_RENDERS.has(clipId)) throw new Error('This clip is already rendering.');
  const clipRow = getClipById(db, clipId);
  if (!clipRow) throw new Error('Clip not found');
  const bundle = getJobBundle(db, clipRow.job_id, { includeRuns: false });
  if (!bundle) throw new Error('Parent job not found');
  if (!bundle.job.source_path || !fs.existsSync(bundle.job.source_path)) {
    throw new Error('Original source video file is no longer available on disk');
  }

  const clipObj = bundle.clips.find(c => c.id === clipId);
  if (!clipObj) throw new Error('Clip not found in job bundle');

  const { jobsDir } = ensureDataDirs();
  const clipsDir = path.join(jobsDir, bundle.job.id, 'clips');
  const prevStatus = clipObj.render_status;
  const prevPath = clipObj.render_path;
  const prevUrl = clipObj.render_url;

  ACTIVE_CLIP_RENDERS.add(clipId);
  updateClipRenderState(db, clipId, { render_status: 'rendering', error_message: null });
  try {
    const res = await renderAndPromoteClip({
      db,
      job: bundle.job,
      clip: clipObj,
      clipsDir,
      jobsDir,
      transcript: bundle.transcript,
      logTag: 'on-demand',
    });
    updateClipRenderState(db, clipId, {
      render_status: 'rendered',
      render_path: res.finalPath,
      render_url: res.publicUrl,
      error_message: null,
      render_check: res.renderCheck || null,
      render_checksum: res.checksum || null,
    });
    return getClipById(db, clipId);
  } catch (err) {
    const keepOld = prevPath && fs.existsSync(prevPath) && prevStatus === 'rendered';
    updateClipRenderState(db, clipId, {
      render_status: keepOld ? 'rendered' : 'failed',
      render_path: keepOld ? prevPath : null,
      render_url: keepOld ? prevUrl : null,
      error_message: err.message,
    });
    throw err;
  } finally {
    ACTIVE_CLIP_RENDERS.delete(clipId);
  }
}

export async function generateMoreClipsBatch(db, jobId, { count = 8, mode = 'fixed', minScore = null } = {}) {
  if (isJobActive(jobId)) {
    throw new Error('Job is currently processing. Wait for the active pipeline to finish before generating another batch.');
  }
  const bundle = getJobBundle(db, jobId, { includeRuns: false });
  if (!bundle) throw new Error('Job not found');
  const { job, clips: existingClips, transcript } = bundle;
  if (!transcript || transcript.length === 0) throw new Error('Job has no transcript yet. Run or retry transcription first.');
  const dur = Number(job.duration_sec || 0);
  if (!Number.isFinite(dur) || dur <= 0) throw new Error('Job duration is missing. Run or retry ingest first.');

  const { jobsDir } = ensureDataDirs();
  const jobDir = path.join(jobsDir, jobId);
  const { audioPeaks, multimodalProfile } = await resolveMultimodalSignalsForJob({ job, jobDir, segments: transcript });
  const excludedIntervals = existingClips.map(c => ({ start_sec: Number(c.start_sec), end_sec: Number(c.end_sec) }));
  const effectiveJob = minScore != null ? { ...job, min_score: minScore } : job;

  const scoringResult = await selectClipsWithHermes({
    job: effectiveJob,
    segments: transcript,
    durationSec: dur,
    memory: listHermesMemory(db),
    recentFeedback: listFeedbackEntries(db, 20),
    audioPeaks,
    multimodalProfile,
    excludedIntervals,
    targetCountOverride: mode === 'all_best' ? null : Math.max(1, Math.min(200, Number(count) || 8)),
    discoveryModeOverride: mode === 'all_best' ? 'all_best' : 'fixed',
  });

  recordHermesRun(db, {
    jobId,
    mode: scoringResult.mode,
    model: scoringResult.model,
    promptSummary: scoringResult.promptSummary,
    rawResponse: scoringResult.rawResponse,
    durationMs: scoringResult.durationMs,
    error: scoringResult.error,
  });

  if (!scoringResult.clips || scoringResult.clips.length === 0) {
    return { batch_index: null, clips: [], exhausted: true, mode: scoringResult.mode };
  }

  const batchIndex = nextBatchIndex(db, jobId);
  const inserted = appendClips(db, jobId, scoringResult.clips, batchIndex);
  prepareClipSubtitles(db, jobId, inserted, transcript, {
    subtitleStyle: job.subtitle_style || 'karaoke',
    showHookBanner: job.show_hook_banner !== false,
  });

  return {
    batch_index: batchIndex,
    clips: getJobBundle(db, jobId, { includeTranscript: false, includeRuns: false }).clips.filter(c => c.batch_index === batchIndex),
    exhausted: false,
    mode: scoringResult.mode,
  };
}
