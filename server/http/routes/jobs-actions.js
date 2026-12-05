import fs from 'node:fs';
import { withTransaction } from '../../db/connection.js';
import { appendClips, nextBatchIndex, updateJob } from '../../db/repositories.js';
import { buildHookFromText, inferTagsFromText, scoreClipWithMemory } from '../../hermes/memory.js';
import { buildExcerptForWindow, fmtTime } from '../../hermes/transcript.js';
import { prepareClipSubtitles } from '../../pipeline/media.js';
import { cancelJob, enqueueJob, isJobActive } from '../../pipeline/queue.js';
import { generateMoreClipsBatch } from '../../pipeline/stages.js';
import { BadRequestError, ConflictError } from '../errors.js';
import { readJsonBody, sendJson } from '../io.js';
import {
  parseManualClipWindow,
  parseMoreClipsOptions,
  parseStageKey,
  requireJobBundle,
} from '../validators.js';

export async function handleJobActionRoutes({ req, res, pathname, db, disableWorker, coordinator }) {
  const retryMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/retry$/);
  if (retryMatch && req.method === 'POST') {
    const jobId = retryMatch[1];
    if (isJobActive(jobId)) throw new ConflictError('Job is already queued or running. Cancel it first to restart.');
    const bundle = requireJobBundle(db, jobId);
    const body = await readJsonBody(req);
    const stageOverride = parseStageKey(body.stage);
    const failedStage = bundle.stages.find(s => s.status === 'failed');
    const fromStage = stageOverride || failedStage?.key || bundle.job.current_stage || 'ingest';
    updateJob(db, jobId, { status: 'queued', error_message: null, current_stage: fromStage });
    if (!disableWorker) enqueueJob(db, jobId, { fromStage });
    sendJson(res, 200, { ok: true, fromStage });
    return true;
  }

  const cancelMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/cancel$/);
  if (cancelMatch && req.method === 'POST') {
    const jobId = cancelMatch[1];
    requireJobBundle(db, jobId);
    const result = cancelJob(db, jobId);
    if (!result.ok) throw new ConflictError('Job is not queued or running.');
    sendJson(res, 200, { ok: true, where: result.where });
    return true;
  }

  const rescoreMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/rescore$/);
  if (rescoreMatch && req.method === 'POST') {
    const bundle = requireJobBundle(db, rescoreMatch[1]);
    const memory = db.prepare('SELECT * FROM hermes_memory').all();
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
    const jobId = manualClipMatch[1];
    if (isJobActive(jobId)) throw new ConflictError('Wait for the running pipeline to finish before adding manual clips.');
    const bundle = requireJobBundle(db, jobId);
    const dur = Number(bundle.job.duration_sec || 0);
    if (!Number.isFinite(dur) || dur <= 0) throw new BadRequestError('Job duration is not available yet.');
    const body = await readJsonBody(req);
    const { start, end } = parseManualClipWindow(body, dur);

    const excerpt = buildExcerptForWindow(bundle.transcript, start, end);
    const hook = String(body.hook || '').trim() || buildHookFromText(excerpt || 'Manual highlight pick', bundle.job.preset);
    const caption = String(body.caption || '').trim() || `${hook}\n\n${(excerpt || '#shorts').slice(0, 140)}`;
    const tags = Array.isArray(body.tags) && body.tags.length > 0 ? body.tags.slice(0, 3) : inferTagsFromText(excerpt, bundle.job.preset);
    const memory = db.prepare('SELECT * FROM hermes_memory').all();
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
    const jobId = moreClipsMatch[1];
    if (isJobActive(jobId) || coordinator.isMoreClipsActive(jobId)) {
      throw new ConflictError('Job is already running a discovery or pipeline task. Wait for it to finish first.');
    }
    requireJobBundle(db, jobId);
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
    const jobId = renderClipsMatch[1];
    if (isJobActive(jobId)) {
      throw new ConflictError('Wait for the running job pipeline to finish (or cancel it) before batch rendering clips.');
    }
    const bundle = requireJobBundle(db, jobId);
    if (!bundle.job.source_path || !fs.existsSync(bundle.job.source_path)) {
      throw new BadRequestError('Original source video missing; cannot render clips.');
    }
    const body = await readJsonBody(req);
    const scope = String(body.scope || 'next_n');
    let targets = [];
    if (scope === 'ids') {
      const idSet = new Set(Array.isArray(body.clip_ids) ? body.clip_ids.map(String) : []);
      targets = bundle.clips.filter(c => idSet.has(c.id));
    } else {
      const pending = bundle.clips.filter(c => c.render_status === 'not_rendered' || c.render_status === 'failed');
      if (scope === 'approved') targets = pending.filter(c => c.status === 'approved');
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
