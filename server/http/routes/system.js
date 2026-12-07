import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../../config.js';
import { seedHermesMemoryOn, withTransaction } from '../../db/connection.js';
import {
  getClipById,
  getHealthCounts,
  getHermesOverview,
  insertFeedbackRow,
  listFeedbackEntries,
} from '../../db/repositories.js';
import { applyMemoryUpdatesToDb, computeFeedbackUpdates } from '../../hermes/memory.js';
import { probeHermesCli } from '../../hermes/cli.js';
import { probeWhisperRuntime } from '../../pipeline/media.js';
import { getSystemResourcesOverview } from '../../pipeline/resources.js';
import { resolveBinaries } from '../../paths.js';
import { ALLOWED_UPLOAD_EXTS } from '../constants.js';
import { readJsonBody, safeSlug, sendJson, serveVideoFile } from '../io.js';

function parseMetric(value, field, { min, max, integer = false }) {
  if (value == null || value === '') return { value: null };
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    return { error: `${field} must be a number between ${min} and ${max}${integer ? ' (whole number)' : ''}` };
  }
  return { value: n };
}

export async function handleSystemRoutes({ req, res, reqUrl, pathname, db, dirs }) {
  if (pathname === '/api/health' && req.method === 'GET') {
    const bins = resolveBinaries();
    const [cli, whisper] = await Promise.all([probeHermesCli(), probeWhisperRuntime()]);
    const resources = await getSystemResourcesOverview({ whisperCuda: Boolean(whisper?.cuda) });
    sendJson(res, 200, {
      ok: true,
      storage: 'sqlite',
      binaries: {
        ffmpeg: Boolean(bins.ffmpeg),
        ffprobe: Boolean(bins.ffprobe),
        ytdlp: Boolean(bins.ytdlp),
        python: Boolean(bins.python),
        hermes: Boolean(bins.hermes),
      },
      hermes: cli,
      whisper,
      resources,
      counts: getHealthCounts(db),
    });
    return true;
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    const maxBytes = getConfig().server.maxUploadBytes;
    let rawName = String(req.headers['x-filename'] || 'video.mp4');
    try { rawName = decodeURIComponent(rawName); } catch {}
    const ext = (path.extname(rawName) || '.mp4').toLowerCase();
    if (!ALLOWED_UPLOAD_EXTS.has(ext)) {
      sendJson(res, 400, { error: `Unsupported video file type "${ext || '(none)'}". Allowed: ${[...ALLOWED_UPLOAD_EXTS].join(', ')}` });
      return true;
    }
    const safeBase = safeSlug(path.basename(rawName, path.extname(rawName)), 'upload');
    const destPath = path.join(dirs.uploadsDir, `${crypto.randomUUID().slice(0, 8)}_${safeBase}${ext}`);

    let bytes = 0;
    let tooLarge = false;
    try {
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(destPath);
        let settled = false;
        const fail = err => { if (!settled) { settled = true; reject(err); } };
        req.on('data', chunk => {
          bytes += chunk.length;
          if (bytes > maxBytes) tooLarge = true;
          if (!tooLarge) out.write(chunk);
        });
        req.on('end', () => out.end());
        out.on('finish', () => { if (!settled) { settled = true; resolve(bytes); } });
        out.on('error', fail);
        req.on('error', fail);
        req.on('aborted', () => fail(new Error('Upload aborted by client')));
      });
    } catch (err) {
      try { fs.unlinkSync(destPath); } catch {}
      if (tooLarge) {
        sendJson(res, 413, { error: `Upload exceeds the ${(maxBytes / (1024 * 1024)).toFixed(0)} MB limit. Raise CLIPSMITH_MAX_UPLOAD_BYTES to upload larger files.` });
      } else if (!res.headersSent) {
        sendJson(res, 400, { error: err?.message || 'Upload failed' });
      }
      return true;
    }
    if (tooLarge) {
      try { fs.unlinkSync(destPath); } catch {}
      sendJson(res, 413, { error: `Upload exceeds the ${(maxBytes / (1024 * 1024)).toFixed(0)} MB limit. Raise CLIPSMITH_MAX_UPLOAD_BYTES to upload larger files.` });
      return true;
    }

    const stat = fs.statSync(destPath);
    if (stat.size === 0) {
      fs.unlinkSync(destPath);
      sendJson(res, 400, { error: 'Uploaded file was empty' });
      return true;
    }
    sendJson(res, 201, { file_path: destPath, filename: path.basename(rawName), size: stat.size });
    return true;
  }

  if (pathname === '/api/feedback' && req.method === 'GET') {
    sendJson(res, 200, listFeedbackEntries(db, 200));
    return true;
  }

  if (pathname === '/api/feedback' && req.method === 'POST') {
    const body = await readJsonBody(req);
    if (!body.clip_id) {
      sendJson(res, 400, { error: 'clip_id is required' });
      return true;
    }
    const clip = getClipById(db, body.clip_id);
    if (!clip) {
      sendJson(res, 404, { error: 'Clip not found' });
      return true;
    }

    const decision = body.decision || 'metrics';
    if (!['approved', 'rejected', 'metrics'].includes(decision)) {
      sendJson(res, 400, { error: `Invalid feedback decision "${decision}".` });
      return true;
    }
    const viewsP = parseMetric(body.views, 'views', { min: 0, max: Number.MAX_SAFE_INTEGER, integer: true });
    const retentionP = parseMetric(body.retention_pct, 'retention_pct', { min: 0, max: 100 });
    const ctrP = parseMetric(body.ctr_pct, 'ctr_pct', { min: 0, max: 100 });
    const ratingP = parseMetric(body.viewer_rating, 'viewer_rating', { min: 1, max: 5, integer: true });
    for (const p of [viewsP, retentionP, ctrP, ratingP]) {
      if (p.error) {
        sendJson(res, 400, { error: p.error });
        return true;
      }
    }
    if (body.notes != null && typeof body.notes !== 'string') {
      sendJson(res, 400, { error: 'notes must be a string' });
      return true;
    }

    const hookWords = String(clip.hook || '').trim().split(/\s+/).filter(Boolean).length;
    const fb = {
      id: crypto.randomUUID(),
      clip_id: clip.id,
      job_id: clip.job_id,
      decision,
      views: viewsP.value,
      retention_pct: retentionP.value,
      ctr_pct: ctrP.value,
      viewer_rating: ratingP.value,
      notes: body.notes || null,
      tags_snapshot: clip.tags,
      hook_words: hookWords,
      created_at: new Date().toISOString(),
    };

    let updates = [];
    withTransaction(db, () => {
      insertFeedbackRow(db, fb);
      const memory = db.prepare('SELECT * FROM hermes_memory').all();
      updates = computeFeedbackUpdates({ memory, clip, feedback: fb });
      applyMemoryUpdatesToDb(db, updates);
    });

    sendJson(res, 201, { ok: true, updates: updates.length });
    return true;
  }

  if (pathname === '/api/hermes' && req.method === 'GET') {
    const forceRefresh = reqUrl.searchParams.get('refresh') === '1';
    const [overview, cli] = [getHermesOverview(db), await probeHermesCli({ force: forceRefresh })];
    sendJson(res, 200, { ...overview, cli });
    return true;
  }

  if (pathname === '/api/seed-hermes' && req.method === 'POST') {
    sendJson(res, 200, seedHermesMemoryOn(db));
    return true;
  }

  if (pathname.startsWith('/media/') && (req.method === 'GET' || req.method === 'HEAD')) {
    const rel = pathname.slice('/media/'.length);
    const target = path.resolve(dirs.dataDir, rel);
    const allowedBase = path.resolve(dirs.jobsDir) + path.sep;
    if (!target.startsWith(allowedBase)) {
      sendJson(res, 403, { error: 'Forbidden media path' });
      return true;
    }
    serveVideoFile(req, res, target);
    return true;
  }

  return false;
}
