import crypto from 'node:crypto';
import fs from 'node:fs';
import { withTransaction } from '../../db/connection.js';
import {
  getClipById,
  getJobBundle,
  insertFeedbackRow,
  listClips,
} from '../../db/repositories.js';
import { applyMemoryUpdatesToDb, computeFeedbackUpdates } from '../../hermes/memory.js';
import { buildExcerptForWindow, fmtTime } from '../../hermes/transcript.js';
import { prepareClipSubtitles } from '../../pipeline/media.js';
import { isJobActive } from '../../pipeline/queue.js';
import { UUID_RE, VALID_CLIP_STATUSES } from '../constants.js';
import { pipeFileWithErrors, readJsonBody, safeSlug, sendJson, serveVideoFile } from '../io.js';

export async function handleClipRoutes({ req, res, reqUrl, pathname, db, coordinator }) {
  if (pathname === '/api/clips' && req.method === 'GET') {
    const jobId = reqUrl.searchParams.get('job_id');
    sendJson(res, 200, listClips(db, jobId));
    return true;
  }

  if (pathname === '/api/clips' && req.method === 'PUT') {
    const body = await readJsonBody(req);
    if (!body.id) {
      sendJson(res, 400, { error: 'clip id is required' });
      return true;
    }
    const existing = getClipById(db, body.id);
    if (!existing) {
      sendJson(res, 404, { error: 'Clip not found' });
      return true;
    }

    for (const field of ['hook', 'caption', 'thumbnail_concept']) {
      if (body[field] !== undefined && typeof body[field] !== 'string') {
        sendJson(res, 400, { error: `${field} must be a string` });
        return true;
      }
    }
    if (body.status !== undefined && !VALID_CLIP_STATUSES.has(body.status)) {
      sendJson(res, 400, { error: `Invalid clip status "${body.status}".` });
      return true;
    }
    if (body.rejection_reason !== undefined && body.rejection_reason !== null && typeof body.rejection_reason !== 'string') {
      sendJson(res, 400, { error: 'rejection_reason must be a string or null' });
      return true;
    }

    const boundsProvided = body.start_sec !== undefined || body.end_sec !== undefined;
    let nextStart = existing.start_sec;
    let nextEnd = existing.end_sec;
    let nextDuration = existing.duration_sec;
    let nextStartLabel = existing.start_label;
    let nextEndLabel = existing.end_label;
    let nextExcerpt = existing.excerpt || '';
    let boundsChanged = false;
    let parentBundle = null;

    if (boundsProvided) {
      if (isJobActive(existing.job_id) || coordinator.isClipRendering(existing.id)) {
        sendJson(res, 409, { error: 'Cannot change clip trim while rendering or pipeline is active.' });
        return true;
      }
      parentBundle = getJobBundle(db, existing.job_id);
      const maxDur = Number(parentBundle?.job?.duration_sec || 0);
      nextStart = body.start_sec !== undefined ? Number(body.start_sec) : existing.start_sec;
      nextEnd = body.end_sec !== undefined ? Number(body.end_sec) : existing.end_sec;
      if (!Number.isFinite(nextStart) || !Number.isFinite(nextEnd) || nextStart < 0 ||
          (maxDur > 0 && nextEnd > maxDur + 0.25) || (nextEnd - nextStart) < 2 || (nextEnd - nextStart) > 60) {
        sendJson(res, 400, { error: 'Trimmed bounds must span 2s..60s inside source duration.' });
        return true;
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

    const nextHook = body.hook !== undefined ? body.hook : existing.hook;
    const nextCaption = body.caption !== undefined ? body.caption : existing.caption;
    const nextStatus = body.status !== undefined ? body.status : existing.status;
    const nextReason = body.rejection_reason !== undefined ? body.rejection_reason : existing.rejection_reason;
    const nextThumb = body.thumbnail_concept !== undefined ? body.thumbnail_concept : existing.thumbnail_concept;

    let learningUpdates = 0;
    withTransaction(db, () => {
      db.prepare(`
        UPDATE clips
        SET hook = ?, caption = ?, status = ?, rejection_reason = ?, thumbnail_concept = ?,
            start_sec = ?, end_sec = ?, duration_sec = ?, start_label = ?, end_label = ?, excerpt = ?,
            render_status = CASE WHEN ? THEN 'not_rendered' ELSE render_status END,
            render_path = CASE WHEN ? THEN NULL ELSE render_path END,
            render_url = CASE WHEN ? THEN NULL ELSE render_url END
        WHERE id = ?
      `).run(
        nextHook, nextCaption, nextStatus, nextReason, nextThumb,
        nextStart, nextEnd, nextDuration, nextStartLabel, nextEndLabel, nextExcerpt,
        boundsChanged && existing.render_status === 'rendered' ? 1 : 0,
        boundsChanged && existing.render_status === 'rendered' ? 1 : 0,
        boundsChanged && existing.render_status === 'rendered' ? 1 : 0,
        body.id
      );

      const alreadyTrained = db.prepare(
        `SELECT COUNT(*) AS c FROM feedback WHERE clip_id = ? AND decision IN ('approved', 'rejected')`
      ).get(existing.id).c > 0;
      if (body.status && body.status !== existing.status && !alreadyTrained && (body.status === 'approved' || body.status === 'rejected')) {
        const hookWords = nextHook.trim().split(/\s+/).filter(Boolean).length;
        const fbRecord = {
          id: crypto.randomUUID(),
          clip_id: existing.id,
          job_id: existing.job_id,
          decision: body.status,
          views: null,
          retention_pct: null,
          ctr_pct: null,
          viewer_rating: null,
          notes: nextReason || `Marked ${body.status} in review`,
          tags_snapshot: existing.tags,
          hook_words: hookWords,
          created_at: new Date().toISOString(),
        };
        insertFeedbackRow(db, fbRecord);
        const memory = db.prepare('SELECT * FROM hermes_memory').all();
        const updates = computeFeedbackUpdates({ memory, clip: { ...existing, hook: nextHook }, feedback: fbRecord });
        applyMemoryUpdatesToDb(db, updates);
        learningUpdates = updates.length;
      }
    });

    if (boundsChanged && parentBundle) {
      if (existing.render_status === 'rendered' && existing.render_path) {
        try { fs.unlinkSync(existing.render_path); } catch {}
      }
      const updated = getClipById(db, body.id);
      if (updated) {
        prepareClipSubtitles(db, existing.job_id, [updated], parentBundle.transcript, {
          subtitleStyle: parentBundle.job.subtitle_style || 'karaoke',
          showHookBanner: parentBundle.job.show_hook_banner !== false,
        });
      }
    }

    sendJson(res, 200, { ...getClipById(db, body.id), learningUpdates });
    return true;
  }

  const clipRenderMatch = pathname.match(/^\/api\/clips\/([^/]+)\/(?:render|rerender)$/);
  if (clipRenderMatch && req.method === 'POST') {
    const clipId = clipRenderMatch[1];
    if (!UUID_RE.test(clipId)) {
      sendJson(res, 400, { error: 'Invalid clip id' });
      return true;
    }
    if (coordinator.isClipRendering(clipId)) {
      sendJson(res, 409, { error: 'This clip is already rendering.' });
      return true;
    }
    const clip = getClipById(db, clipId);
    if (!clip) {
      sendJson(res, 404, { error: 'Clip not found' });
      return true;
    }
    const bundle = getJobBundle(db, clip.job_id);
    if (isJobActive(clip.job_id) || bundle?.job?.status === 'paused') {
      sendJson(res, 409, { error: 'Wait for the running/paused job pipeline to finish (or cancel it) before rendering a clip.' });
      return true;
    }
    if (!bundle?.job?.source_path || !fs.existsSync(bundle.job.source_path)) {
      sendJson(res, 400, { error: 'Original source video missing; cannot render.' });
      return true;
    }
    void coordinator.queueBackgroundClipRenders(clip.job_id, [clipId]);
    sendJson(res, 202, { ok: true, rendering: true });
    return true;
  }

  const clipDownloadMatch = pathname.match(/^\/api\/clips\/([^/]+)\/download$/);
  if (clipDownloadMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    const clip = getClipById(db, clipDownloadMatch[1]);
    if (!clip || !clip.render_path || !fs.existsSync(clip.render_path)) {
      sendJson(res, 404, { error: 'Rendered MP4 not available for this clip yet.' });
      return true;
    }
    serveVideoFile(req, res, clip.render_path, { downloadName: `${safeSlug(clip.hook, 'clip')}.mp4` });
    return true;
  }

  const clipSrtMatch = pathname.match(/^\/api\/clips\/([^/]+)\/subtitles$/);
  if (clipSrtMatch && req.method === 'GET') {
    const clip = getClipById(db, clipSrtMatch[1]);
    const srtPath = clip?.subtitle_path ? clip.subtitle_path.replace(/\.ass$/i, '.srt') : null;
    if (!srtPath || !fs.existsSync(srtPath)) {
      sendJson(res, 404, { error: 'Subtitles not found' });
      return true;
    }
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeSlug(clip.hook, 'clip')}.srt"`,
    });
    pipeFileWithErrors(res, srtPath);
    return true;
  }

  return false;
}
