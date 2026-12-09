import { withTransaction } from '../../db/connection.js';
import { listHermesMemory, updateJob } from '../../db/repositories.js';
import { clearPreflightCache, probeHermesCli } from '../../hermes/cli.js';
import { scoreBatchCalibrated } from '../../hermes.js';
import { cancelJob, enqueueJob, isJobActive, pauseJob } from '../../pipeline/queue.js';
import { generateMoreClipsBatch } from '../../pipeline/stages.js';
import { BadRequestError, ConflictError } from '../errors.js';
import { readJsonBody, sendJson } from '../io.js';
import {
  assertJobIdle,
  assertSourcePresent,
  parseHermesModelInput,
  parseHermesReasoningInput,
  parseMoreClipsOptions,
  parseStageKey,
  requireJobBundle,
  requireUuid,
} from '../validators.js';
import { handleJobEditingRoutes } from './jobs-editing.js';

export async function handleJobActionRoutes({ req, res, pathname, db, disableWorker, coordinator }) {
  if (await handleJobEditingRoutes({ req, res, pathname, db })) return true;
  const retryMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/retry$/);
  if (retryMatch && req.method === 'POST') {
    const jobId = requireUuid(retryMatch[1]);
    if (isJobActive(jobId)) throw new ConflictError('Job is already queued or running. Cancel it first to restart.');
    const bundle = requireJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
    const body = await readJsonBody(req);
    const stageOverride = parseStageKey(body.stage);
    const failedStage = bundle.stages.find(s => s.status === 'failed');
    const fromStage = stageOverride || failedStage?.key || bundle.job.current_stage || 'ingest';
    const patch = { status: 'queued', error_message: null, current_stage: fromStage };
    if (Object.hasOwn(body, 'hermes_model')) patch.hermes_model = parseHermesModelInput(body.hermes_model);
    if (Object.hasOwn(body, 'hermes_reasoning')) patch.hermes_reasoning = parseHermesReasoningInput(body.hermes_reasoning);
    updateJob(db, jobId, patch);
    if (fromStage === 'score' || Object.hasOwn(patch, 'hermes_model')) {
      clearPreflightCache();
      if (!disableWorker && !patch.hermes_model) void probeHermesCli({ force: true });
    }
    if (!disableWorker) enqueueJob(db, jobId, { fromStage });
    sendJson(res, 200, {
      ok: true,
      fromStage,
      hermes_model: Object.hasOwn(patch, 'hermes_model') ? patch.hermes_model : bundle.job.hermes_model,
      hermes_reasoning: patch.hermes_reasoning || bundle.job.hermes_reasoning,
    });
    return true;
  }

  const pauseMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/pause$/);
  if (pauseMatch && req.method === 'POST') {
    const jobId = requireUuid(pauseMatch[1]);
    const bundle = requireJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
    const result = pauseJob(db, jobId);
    if (result.ok) {
      sendJson(res, 200, { ok: true, where: result.where, status: 'paused' });
      return true;
    }
    if (bundle.job.status === 'processing') {
      db.prepare(`UPDATE pipeline_stages SET status = 'paused', error = NULL WHERE job_id = ? AND status = 'running'`).run(jobId);
      updateJob(db, jobId, { status: 'paused', error_message: null });
      sendJson(res, 200, { ok: true, where: 'stale', status: 'paused' });
      return true;
    }
    throw new ConflictError('Job is not queued or running.');
  }

  const resumeMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/resume$/);
  if (resumeMatch && req.method === 'POST') {
    const jobId = requireUuid(resumeMatch[1]);
    if (isJobActive(jobId)) throw new ConflictError('Job is already queued or running.');
    const bundle = requireJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
    if (!['paused', 'failed', 'cancelled'].includes(bundle.job.status)) {
      throw new ConflictError(`Cannot resume a job with status "${bundle.job.status}".`);
    }
    const body = await readJsonBody(req);
    const stageOverride = parseStageKey(body.stage);
    const firstUnfinished = bundle.stages.find(s => s.status !== 'done')?.key;
    const fromStage = stageOverride || firstUnfinished || bundle.job.current_stage || 'ingest';
    updateJob(db, jobId, { status: 'queued', error_message: null, current_stage: fromStage });
    if (!disableWorker) enqueueJob(db, jobId, { fromStage, resume: true });
    sendJson(res, 200, { ok: true, fromStage, status: 'queued' });
    return true;
  }

  const cancelMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/cancel$/);
  if (cancelMatch && req.method === 'POST') {
    const jobId = requireUuid(cancelMatch[1]);
    requireJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
    coordinator.abortJobRenders(jobId);
    await coordinator.waitForJobRenders(jobId);
    const result = cancelJob(db, jobId);
    if (!result.ok) throw new ConflictError('Job is not queued, running, or paused.');
    sendJson(res, 200, { ok: true, where: result.where });
    return true;
  }

  const rescoreMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/rescore$/);
  if (rescoreMatch && req.method === 'POST') {
    const bundle = requireJobBundle(db, requireUuid(rescoreMatch[1]), { includeTranscript: false, includeRuns: false });
    const memory = listHermesMemory(db);
    const calibrated = scoreBatchCalibrated(bundle.clips, Number(bundle.job?.duration_sec || 0), memory);
    let updatedClips;
    withTransaction(db, () => {
      const upd = db.prepare('UPDATE clips SET score = ?, base_score = ?, feedback_boost = ? WHERE id = ?');
      updatedClips = calibrated.map(c => {
        upd.run(c.score, c.base_score, c.feedback_boost, c.id);
        return c;
      }).sort((a, b) => b.score - a.score);
    });
    sendJson(res, 200, { ok: true, clips: updatedClips });
    return true;
  }

  const moreClipsMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/more-clips$/);
  if (moreClipsMatch && req.method === 'POST') {
    const jobId = requireUuid(moreClipsMatch[1]);
    const bundle = requireJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
    assertJobIdle(bundle.job, 'Job is already active or paused mid-pipeline. Resume or cancel it first.');
    if (coordinator.isMoreClipsActive(jobId)) {
      throw new ConflictError('Job is already active or paused mid-pipeline. Resume or cancel it first.');
    }
    const { mode, count, renderTopN, minScore } = parseMoreClipsOptions(await readJsonBody(req));

    coordinator.addMoreClipsActive(jobId);
    try {
      const result = await generateMoreClipsBatch(db, jobId, { count, mode, renderTopN: 0, minScore });
      if (!result.exhausted && result.clips.length > 0 && renderTopN > 0) {
        const topIds = [...result.clips]
          .sort((a, b) => Number(b.score) - Number(a.score))
          .slice(0, renderTopN)
          .map(c => c.id);
        void coordinator.queueBackgroundClipRenders(jobId, topIds);
      }
      sendJson(res, 200, {
        ok: true,
        batch_index: result.batch_index,
        clips: result.clips,
        exhausted: result.exhausted,
        mode: result.mode,
        rendering_queued: Math.min(renderTopN, result.clips?.length || 0),
      });
    } catch (err) {
      throw new BadRequestError(err?.message || 'Failed to generate next batch of clips.');
    } finally {
      coordinator.deleteMoreClipsActive(jobId);
    }
    return true;
  }

  const renderClipsMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/render-clips$/);
  if (renderClipsMatch && req.method === 'POST') {
    const jobId = requireUuid(renderClipsMatch[1]);
    const bundle = requireJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
    assertJobIdle(bundle.job, 'Wait for the running/paused job pipeline to finish (or cancel it) before batch rendering clips.');
    assertSourcePresent(bundle, 'Original source video missing; cannot render clips.');
    const body = await readJsonBody(req);
    const scope = String(body.scope || 'next_n');
    let targets = [];
    if (scope === 'ids') {
      const idSet = new Set(Array.isArray(body.clip_ids) ? body.clip_ids.map(String) : []);
      targets = bundle.clips.filter(c => idSet.has(c.id));
    } else {
      const pending = bundle.clips.filter(c => c.render_status === 'not_rendered' || c.render_status === 'failed');
      if (scope === 'approved') targets = pending.filter(c => c.status === 'approved');
      else if (scope === 'failed') targets = pending.filter(c => c.render_status === 'failed');
      else if (scope === 'all') targets = pending;
      else {
        const limit = Math.max(1, Math.min(200, Number(body.count) || Number(bundle.job.render_top_n) || 6));
        targets = [...pending]
          .sort((a, b) => (Number(b.score) - Number(a.score)) || (Number(a.start_sec) - Number(b.start_sec)))
          .slice(0, limit);
      }
    }
    targets = targets.filter(c => !coordinator.isClipRendering(c.id));
    if (targets.length === 0) {
      sendJson(res, 200, { ok: true, queued: 0, clip_ids: [] });
      return true;
    }
    void coordinator.queueBackgroundClipRenders(jobId, targets.map(c => c.id));
    sendJson(res, 202, { ok: true, queued: targets.length, clip_ids: targets.map(c => c.id) });
    return true;
  }

  return false;
}
