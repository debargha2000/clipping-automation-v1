import fs from 'node:fs';
import path from 'node:path';
import { appendClips, getJobBundle, nextBatchIndex, recordHermesRun } from '../../db/repositories.js';
import { serializeFeedback } from '../../db/serializers.js';
import { selectClipsWithHermes } from '../../hermes/cli.js';
import { promoteRenderedFile, removeFileDeferred } from '../../infra/process.js';
import { ensureDataDirs } from '../../paths.js';
import { prepareClipSubtitles, renderSingleClip } from '../media.js';
import { ACTIVE_CLIP_RENDERS, isJobActive, runWithConcurrencyPool, serializeRenderTask } from '../queue.js';
import { computeResourcePlan } from '../resources.js';
import { resolveMultimodalSignalsForJob } from './signal-cache.js';

export async function renderClipById(db, clipId) {
  if (ACTIVE_CLIP_RENDERS.has(clipId)) throw new Error('This clip is already rendering.');
  const row = db.prepare('SELECT * FROM clips WHERE id = ?').get(clipId);
  if (!row) throw new Error('Clip not found');
  const bundle = getJobBundle(db, row.job_id);
  if (!bundle) throw new Error('Parent job not found');
  if (!bundle.job.source_path || !fs.existsSync(bundle.job.source_path)) {
    throw new Error('Original source video file is no longer available on disk');
  }

  let clipObj = bundle.clips.find(c => c.id === clipId);
  if (!clipObj) throw new Error('Clip not found in job bundle');

  if (!clipObj.subtitle_path || !fs.existsSync(clipObj.subtitle_path)) {
    prepareClipSubtitles(db, bundle.job.id, [clipObj], bundle.transcript, {
      subtitleStyle: bundle.job.subtitle_style || 'karaoke',
      showHookBanner: bundle.job.show_hook_banner !== false,
    });
    clipObj = getJobBundle(db, bundle.job.id).clips.find(c => c.id === clipId);
  }

  const { jobsDir } = ensureDataDirs();
  const clipsDir = path.join(jobsDir, bundle.job.id, 'clips');
  const outPath = path.join(clipsDir, `${clipObj.id}.mp4`);
  const tmpPath = path.join(clipsDir, `${clipObj.id}.${Date.now()}.tmp.mp4`);
  const prevStatus = clipObj.render_status;
  const prevPath = clipObj.render_path;
  const prevUrl = clipObj.render_url;

  ACTIVE_CLIP_RENDERS.add(clipId);
  db.prepare(`UPDATE clips SET render_status = 'rendering', error_message = NULL WHERE id = ?`).run(clipId);
  try {
    await serializeRenderTask(livePlan => renderSingleClip({
      sourcePath: bundle.job.source_path,
      clip: clipObj,
      outputPath: tmpPath,
      subtitlePath: clipObj.subtitle_path,
      videoWidth: bundle.job.video_width,
      videoHeight: bundle.job.video_height,
      reframeMode: bundle.job.reframe_mode || 'blur_fit',
      renderThreads: livePlan?.ffmpegThreadsPerWorker || 0,
    }));
    const finalPath = await promoteRenderedFile(tmpPath, outPath, {
      onPromoted: meta => {
        if (meta.attemptsUsed > 1 || meta.strategy !== 'rename') {
          console.info(`[on-demand] Promoted ${clipId} -> ${path.basename(meta.finalPath)} (${meta.strategy}, attempts=${meta.attemptsUsed}, locks=${meta.lockCodes.join(',')})`);
        }
      },
    });
    if (prevPath && path.resolve(prevPath) !== path.resolve(finalPath)) {
      void removeFileDeferred(prevPath);
    }
    const publicUrl = `/media/jobs/${bundle.job.id}/clips/${path.basename(finalPath)}?v=${Date.now()}`;
    db.prepare(`UPDATE clips SET render_status = 'rendered', render_path = ?, render_url = ?, error_message = NULL WHERE id = ?`)
      .run(finalPath, publicUrl, clipId);
    return getJobBundle(db, bundle.job.id).clips.find(c => c.id === clipId);
  } catch (err) {
    void removeFileDeferred(tmpPath);
    const keepOld = prevPath && fs.existsSync(prevPath) && prevStatus === 'rendered';
    db.prepare(`UPDATE clips SET render_status = ?, render_path = ?, render_url = ?, error_message = ? WHERE id = ?`)
      .run(keepOld ? 'rendered' : 'failed', keepOld ? prevPath : null, keepOld ? prevUrl : null, err.message, clipId);
    throw err;
  } finally {
    ACTIVE_CLIP_RENDERS.delete(clipId);
  }
}

export async function renderClipsBatch(db, clipIds) {
  const plan = await computeResourcePlan();
  return runWithConcurrencyPool(clipIds, plan.renderWorkers, async id => {
    try {
      const updated = await renderClipById(db, id);
      return { id, ok: true, clip: updated };
    } catch (err) {
      return { id, ok: false, error: err.message };
    }
  });
}

export async function generateMoreClipsBatch(db, jobId, { count = 8, mode = 'fixed', renderTopN = 0, minScore = null } = {}) {
  if (isJobActive(jobId)) {
    throw new Error('Job is currently processing. Wait for the active pipeline to finish before generating another batch.');
  }
  const bundle = getJobBundle(db, jobId);
  if (!bundle) throw new Error('Job not found');
  const { job, clips: existingClips, transcript } = bundle;
  if (!transcript || transcript.length === 0) throw new Error('Job has no transcript yet. Run or retry transcription first.');
  const dur = Number(job.duration_sec || 0);
  if (!Number.isFinite(dur) || dur <= 0) throw new Error('Job duration is missing. Run or retry ingest first.');

  const { jobsDir } = ensureDataDirs();
  const jobDir = path.join(jobsDir, jobId);
  const { audioPeaks, multimodalProfile } = await resolveMultimodalSignalsForJob({ job, jobDir, segments: transcript });

  const memory = db.prepare('SELECT * FROM hermes_memory').all();
  const recentFeedback = db.prepare('SELECT * FROM feedback ORDER BY created_at DESC LIMIT 20').all().map(serializeFeedback);
  const excludedIntervals = existingClips.map(c => ({ start_sec: Number(c.start_sec), end_sec: Number(c.end_sec) }));
  const effectiveJob = minScore != null ? { ...job, min_score: minScore } : job;

  const scoringResult = await selectClipsWithHermes({
    job: effectiveJob,
    segments: transcript,
    durationSec: dur,
    memory,
    recentFeedback,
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

  const topK = Math.max(0, Math.min(inserted.length, Number(renderTopN) || 0));
  if (topK > 0) {
    const toRender = [...inserted].sort((a, b) => Number(b.score) - Number(a.score)).slice(0, topK).map(c => c.id);
    void renderClipsBatch(db, toRender);
  }

  return {
    batch_index: batchIndex,
    clips: getJobBundle(db, jobId).clips.filter(c => c.batch_index === batchIndex),
    exhausted: false,
    mode: scoringResult.mode,
    rendering_queued: topK,
  };
}
