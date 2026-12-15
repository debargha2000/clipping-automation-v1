import fs from 'node:fs';
import { withTransaction } from '../../db/connection.js';
import { getClipById, getJobBundle, listClips, updateClipRenderState } from '../../db/repositories.js';
import { recordClipFeedbackAndLearn } from '../../hermes/memory.js';
import { buildExcerptForWindow, fmtTime } from '../../hermes/transcript.js';
import { getDataDirs } from '../../paths.js';
import { removeFileDeferred } from '../../infra/process.js';
import { prepareClipSubtitles } from '../../pipeline/media.js';
import { archiveRemovedClipFiles } from '../../pipeline/reconcile.js';
import { verifyStoredChecksum } from '../../pipeline/rendered-output-check.js';
import { buildSrtPathFromAss } from '../../subtitles.js';
import { VALID_CLIP_STATUSES } from '../constants.js';
import { BadRequestError, ConflictError, NotFoundError } from '../errors.js';
import { pipeFileWithErrors, readJsonBody, safeSlug, sendJson, serveVideoFile } from '../io.js';
import { assertJobIdle, assertSourcePresent, parseHookInput, requireClip, requireJobBundle } from '../validators.js';
import { handleClipPreviewAndTriageRoutes } from './clip-preview.js';

export async function handleClipRoutes({ req, res, reqUrl, pathname, db, coordinator }) {
  if (pathname === '/api/clips' && req.method === 'GET') {
    const jobId = reqUrl.searchParams.get('job_id');
    sendJson(res, 200, listClips(db, jobId));
    return true;
  }

  if (pathname === '/api/clips' && req.method === 'PUT') {
    const body = await readJsonBody(req);
    if (!body.id) throw new BadRequestError('clip id is required');
    const existing = requireClip(db, body.id);

    for (const field of ['hook', 'caption', 'thumbnail_concept']) {
      if (body[field] !== undefined && typeof body[field] !== 'string') {
        throw new BadRequestError(`${field} must be a string`);
      }
    }
    const parsedHook = body.hook !== undefined ? parseHookInput(body.hook) : undefined;
    if (body.status !== undefined && !VALID_CLIP_STATUSES.has(body.status)) {
      throw new BadRequestError(`Invalid clip status "${body.status}".`);
    }
    if (body.rejection_reason !== undefined && body.rejection_reason !== null && typeof body.rejection_reason !== 'string') {
      throw new BadRequestError('rejection_reason must be a string or null');
    }
    if (body.framing_x !== undefined && body.framing_x !== null &&
        (typeof body.framing_x !== 'number' || !Number.isFinite(body.framing_x) || body.framing_x < 0 || body.framing_x > 1)) {
      throw new BadRequestError('framing_x must be a number from 0 to 1, or null for automatic framing.');
    }

    const boundsProvided = body.start_sec !== undefined || body.end_sec !== undefined;
    const framingProvided = Object.hasOwn(body, 'framing_x');
    const renderAffectingInputProvided = boundsProvided || body.hook !== undefined || framingProvided;
    let nextStart = existing.start_sec;
    let nextEnd = existing.end_sec;
    let nextDuration = existing.duration_sec;
    let nextStartLabel = existing.start_label;
    let nextEndLabel = existing.end_label;
    let nextExcerpt = existing.excerpt || '';
    let boundsChanged = false;
    let parentBundle = null;

    if (renderAffectingInputProvided) {
      assertJobIdle(existing.job_id, 'Cannot change rendered inputs while rendering or pipeline is active.');
      if (coordinator.isClipRendering(existing.id)) {
        throw new ConflictError('Cannot change rendered inputs while rendering or pipeline is active.');
      }
      parentBundle = getJobBundle(db, existing.job_id, { includeRuns: false });
    }

    if (boundsProvided) {
      const maxDur = Number(parentBundle?.job?.duration_sec || 0);
      nextStart = body.start_sec !== undefined ? Number(body.start_sec) : existing.start_sec;
      nextEnd = body.end_sec !== undefined ? Number(body.end_sec) : existing.end_sec;
      if (!Number.isFinite(nextStart) || !Number.isFinite(nextEnd) || nextStart < 0 ||
          (maxDur > 0 && nextEnd > maxDur + 0.25) || (nextEnd - nextStart) < 2 || (nextEnd - nextStart) > 60) {
        throw new BadRequestError('Trimmed bounds must span 2s..60s inside source duration.');
      }
      nextStart = Number(nextStart.toFixed(2));
      nextEnd = Number(Math.min(maxDur > 0 ? maxDur : nextEnd, nextEnd).toFixed(2));
      boundsChanged = Math.abs(nextStart - existing.start_sec) > 0.01 || Math.abs(nextEnd - existing.end_sec) > 0.01;
      if (boundsChanged) {
        nextDuration = Number((nextEnd - nextStart).toFixed(2));
        nextStartLabel = fmtTime(nextStart);
        nextEndLabel = fmtTime(nextEnd);
        nextExcerpt = buildExcerptForWindow(parentBundle?.transcript || [], nextStart, nextEnd);
      }
    }

    const nextHook = parsedHook !== undefined ? parsedHook : existing.hook;
    const nextCaption = body.caption !== undefined ? body.caption : existing.caption;
    const nextStatus = body.status !== undefined ? body.status : existing.status;
    const nextReason = body.rejection_reason !== undefined ? body.rejection_reason : existing.rejection_reason;
    const nextThumb = body.thumbnail_concept !== undefined ? body.thumbnail_concept : existing.thumbnail_concept;
    const nextFramingX = framingProvided ? body.framing_x : existing.framing_x ?? null;
    const hookChanged = body.hook !== undefined && nextHook !== existing.hook;
    const framingChanged = framingProvided && nextFramingX !== (existing.framing_x ?? null);
    const renderInputChanged = boundsChanged || hookChanged || framingChanged;
    const invalidateRender = renderInputChanged && existing.render_status === 'rendered' ? 1 : 0;

    let learningUpdates = 0;
    withTransaction(db, () => {
      db.prepare(`
        UPDATE clips
        SET hook = ?, caption = ?, status = ?, rejection_reason = ?, thumbnail_concept = ?,
            start_sec = ?, end_sec = ?, duration_sec = ?, start_label = ?, end_label = ?, excerpt = ?, framing_x = ?,
            render_status = CASE WHEN ? THEN 'not_rendered' ELSE render_status END,
            render_path = CASE WHEN ? THEN NULL ELSE render_path END,
            render_url = CASE WHEN ? THEN NULL ELSE render_url END,
            render_check_json = CASE WHEN ? THEN NULL ELSE render_check_json END,
            render_checksum = CASE WHEN ? THEN NULL ELSE render_checksum END
        WHERE id = ?
      `).run(
        nextHook, nextCaption, nextStatus, nextReason, nextThumb,
        nextStart, nextEnd, nextDuration, nextStartLabel, nextEndLabel, nextExcerpt, nextFramingX,
        invalidateRender, invalidateRender, invalidateRender, invalidateRender, invalidateRender, existing.id
      );

      const lastFb = db.prepare(
        `SELECT decision FROM feedback WHERE clip_id = ? AND decision IN ('approved', 'rejected') ORDER BY created_at DESC LIMIT 1`
      ).get(existing.id);
      if (body.status && body.status !== existing.status && (body.status === 'approved' || body.status === 'rejected')) {
        if (!lastFb || lastFb.decision !== body.status) {
          learningUpdates = recordClipFeedbackAndLearn(db, { ...existing, hook: nextHook }, {
            decision: body.status,
            outcomeScale: lastFb ? 1.8 : 1.0,
            notes: nextReason || (lastFb ? `Reversed ${lastFb.decision} → ${body.status} in review` : `Marked ${body.status} in review`),
          });
        }
      }
    });

    if (renderInputChanged) {
      if (!parentBundle) parentBundle = getJobBundle(db, existing.job_id, { includeRuns: false });
      if (invalidateRender && existing.render_path) {
        try {
          archiveRemovedClipFiles(existing.job_id, [existing.id], {
            jobsDir: getDataDirs().jobsDir,
            reason: 'render-invalidation',
          });
        } catch {
          // Archive is best-effort preservation; fall through to removal below.
        }
        if (fs.existsSync(existing.render_path)) void removeFileDeferred(existing.render_path);
      }
      const updated = getClipById(db, existing.id);
      if (updated && parentBundle) {
        prepareClipSubtitles(db, existing.job_id, [updated], parentBundle.transcript, {
          subtitleStyle: parentBundle.job.subtitle_style || 'karaoke',
          showHookBanner: parentBundle.job.show_hook_banner !== false,
        });
      }
    }

    sendJson(res, 200, { ...getClipById(db, existing.id), learningUpdates });
    return true;
  }

  if (await handleClipPreviewAndTriageRoutes({ req, res, pathname, db })) return true;

  const clipRenderMatch = pathname.match(/^\/api\/clips\/([^/]+)\/(?:render|rerender)$/);
  if (clipRenderMatch && req.method === 'POST') {
    const clip = requireClip(db, clipRenderMatch[1]);
    if (coordinator.isClipRendering(clip.id)) throw new ConflictError('This clip is already rendering.');
    const bundle = requireJobBundle(db, clip.job_id, { includeTranscript: false, includeRuns: false });
    assertJobIdle(bundle.job, 'Wait for the running/paused job pipeline to finish (or cancel it) before rendering a clip.');
    assertSourcePresent(bundle, 'Original source video missing; cannot render.');
    void coordinator.queueBackgroundClipRenders(clip.job_id, [clip.id]);
    sendJson(res, 202, { ok: true, rendering: true });
    return true;
  }

  const clipDownloadMatch = pathname.match(/^\/api\/clips\/([^/]+)\/download$/);
  if (clipDownloadMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    const clip = requireClip(db, clipDownloadMatch[1]);
    if (!clip.render_path || !fs.existsSync(clip.render_path)) {
      throw new NotFoundError('Rendered MP4 not available for this clip yet.');
    }
    const integrity = await verifyStoredChecksum(clip);
    if (!integrity.ok) {
      updateClipRenderState(db, clip.id, { render_status: 'not_rendered', render_path: null, render_url: null, error_message: null });
      throw new ConflictError('Rendered output failed integrity check; re-render required.');
    }
    serveVideoFile(req, res, clip.render_path, { downloadName: `${safeSlug(clip.hook, 'clip')}.mp4` });
    return true;
  }

  const clipSrtMatch = pathname.match(/^\/api\/clips\/([^/]+)\/subtitles$/);
  if (clipSrtMatch && req.method === 'GET') {
    const clip = requireClip(db, clipSrtMatch[1]);
    const srtPath = buildSrtPathFromAss(clip.subtitle_path);
    if (!srtPath || !fs.existsSync(srtPath)) throw new NotFoundError('Subtitles not found');
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeSlug(clip.hook, 'clip')}.srt"`,
    });
    pipeFileWithErrors(res, srtPath);
    return true;
  }

  return false;
}
