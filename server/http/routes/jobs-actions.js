import { withTransaction } from '../../db/connection.js';
import { appendClips, listHermesMemory, nextBatchIndex, updateJob } from '../../db/repositories.js';
import { buildHookFromText, inferTagsFromText, scoreClipWithMemory } from '../../hermes/memory.js';
import { buildExcerptForWindow, fmtTime } from '../../hermes/transcript.js';
import { prepareClipSubtitles } from '../../pipeline/media.js';
import { cancelJob, enqueueJob, isJobActive, pauseJob } from '../../pipeline/queue.js';
import { generateMoreClipsBatch } from '../../pipeline/stages.js';
import { BadRequestError, ConflictError } from '../errors.js';
import { readJsonBody, sendJson } from '../io.js';
import {
  assertJobIdle,
  assertSourcePresent,
  parseManualClipWindow,
  parseMoreClipsOptions,
  parseStageKey,
  requireJobBundle,
  requireUuid,
} from '../validators.js';

export async function handleJobActionRoutes({ req, res, pathname, db, disableWorker, coordinator }) {
  const retryMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/retry$/);
  if (retryMatch && req.method === 'POST') {
    const jobId = requireUuid(retryMatch[1]);
    if (isJobActive(jobId)) throw new ConflictError('Job is already queued or running. Cancel it first to restart.');
    const bundle = requireJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
    const body = await readJsonBody(req);
    const stageOverride = parseStageKey(body.stage);
    const failedStage = bundle.stages.find(s => s.status === 'failed');
    const fromStage = stageOverride || failedStage?.key || bundle.job.current_stage || 'ingest';
    updateJob(db, jobId, { status: 'queued', error_message: null, current_stage: fromStage });
    if (!disableWorker) enqueueJob(db, jobId, { fromStage });
    sendJson(res, 200, { ok: true, fromStage });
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
    const result = cancelJob(db, jobId);
    if (!result.ok) throw new ConflictError('Job is not queued, running, or paused.');
    sendJson(res, 200, { ok: true, where: result.where });
    return true;
  }

  const rescoreMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/rescore$/);
  if (rescoreMatch && req.method === 'POST') {
    const bundle = requireJobBundle(db, requireUuid(rescoreMatch[1]), { includeTranscript: false, includeRuns: false });
    const memory = listHermesMemory(db);
    let updatedClips;
    withTransaction(db, () => {
      const upd = db.prepare('UPDATE clips SET score = ?, base_score = ?, feedback_boost = ? WHERE id = ?');
      updatedClips = bundle.clips.map(c => {
        const scored = scoreClipWithMemory({
          baseScore: c.base_score ?? c.score,
          tags: c.tags,
          hook: c.hook,
          memory,
        });
        upd.run(scored.score, scored.base_score, scored.feedback_boost, c.id);
        return { ...c, ...scored };
      }).sort((a, b) => b.score - a.score);
    });
    sendJson(res, 200, { ok: true, clips: updatedClips });
    return true;
  }

  const manualClipMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/clips$/);
  if (manualClipMatch && req.method === 'POST') {
    const jobId = requireUuid(manualClipMatch[1]);
    const bundle = requireJobBundle(db, jobId, { includeRuns: false });
    assertJobIdle(bundle.job, 'Wait for the running/paused job pipeline to finish (or cancel it) before adding manual clips.');
    const dur = Number(bundle.job.duration_sec || 0);
    if (!Number.isFinite(dur) || dur <= 0) throw new BadRequestError('Job duration is not available yet.');
    const body = await readJsonBody(req);
    const { start, end } = parseManualClipWindow(body, dur);

    const excerpt = buildExcerptForWindow(bundle.transcript, start, end);
    const hook = String(body.hook || '').trim() || buildHookFromText(excerpt || 'Manual highlight pick', bundle.job.preset);
    const caption = String(body.caption || '').trim() || `${hook}\n\n${(excerpt || '#shorts').slice(0, 140)}`;
    const tags = Array.isArray(body.tags) && body.tags.length > 0 ? body.tags.slice(0, 3) : inferTagsFromText(excerpt, bundle.job.preset);
    const memory = listHermesMemory(db);
    const scored = scoreClipWithMemory({ baseScore: 75, tags, hook, memory });
    const batchIdx = Math.max(1, nextBatchIndex(db, jobId) - 1);

    const [inserted] = appendClips(db, jobId, [{
      start_sec: start,
      end_sec: end,
      duration_sec: Number((end - start).toFixed(2)),
      start_label: fmtTime(start),
      end_label: fmtTime(end),
      hook,
      caption,
      excerpt,
      rationale: String(body.rationale || `Manual peak clip picked at ${fmtTime(start)}–${fmtTime(end)}.`),
      tags,
      thumbnail_concept: `Vertical frame at ${fmtTime(start)}`,
      render_status: 'not_rendered',
      ...scored,
    }], batchIdx);
    prepareClipSubtitles(db, jobId, [inserted], bundle.transcript, {
      subtitleStyle: bundle.job.subtitle_style || 'karaoke',
      showHookBanner: bundle.job.show_hook_banner !== false,
    });
    sendJson(res, 201, { clip: requireJobBundle(db, jobId).clips.find(c => c.id === inserted.id) });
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
