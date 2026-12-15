import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../../config.js';
import { seedHermesMemoryOn, withTransaction } from '../../db/connection.js';
import { getHealthCounts, getHermesOverview, listFeedbackEntries, updateClipRenderState } from '../../db/repositories.js';
import { probeHermesCli } from '../../hermes/cli.js';
import { recordClipFeedbackAndLearn } from '../../hermes/memory.js';
import { createDataBackup, validateBackupDir } from '../../infra/backup.js';
import { assertWithinDataQuota } from '../../infra/storage-guard.js';
import { isPathInside, removeFileSafeSync } from '../../infra/process.js';
import { resolveBinaries } from '../../paths.js';
import { probeWhisperRuntime } from '../../pipeline/media.js';
import { parseClipArtifactFilename } from '../../pipeline/reconcile-fs.js';
import { verifyStoredChecksum } from '../../pipeline/rendered-output-check.js';
import { getSystemResourcesOverview } from '../../pipeline/resources.js';
import { ALLOWED_UPLOAD_EXTS } from '../constants.js';
import { BadRequestError, ForbiddenError, PayloadTooLargeError } from '../errors.js';
import { readJsonBody, safeSlug, sendJson, serveVideoFile } from '../io.js';
import { requireClip, requireJobBundle } from '../validators.js';

// Positive /media integrity verdicts, keyed `${filePath}|${mtimeMs}|${size}`, so HTTP range
// requests do not re-hash the file on every request. Only positive verdicts are cached;
// failed verdicts re-check every time (the file may have been re-rendered).
const MEDIA_INTEGRITY_OK = new Map();
const MEDIA_INTEGRITY_CACHE_LIMIT = 512;

function parseMetric(value, field, { min, max, integer = false }) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    throw new BadRequestError(`${field} must be a number between ${min} and ${max}${integer ? ' (whole number)' : ''}`);
  }
  return n;
}

export async function handleSystemRoutes({ req, res, reqUrl, pathname, db, dirs }) {
  if (pathname === '/api/health' && req.method === 'GET') {
    const bins = resolveBinaries();
    const [cli, whisper] = await Promise.all([probeHermesCli(), probeWhisperRuntime()]);
    const resources = await getSystemResourcesOverview({ whisperCuda: Boolean(whisper?.cuda) });
    sendJson(res, 200, {
      ok: true,
      storage: 'sqlite',
      binaries: { ffmpeg: Boolean(bins.ffmpeg), ffprobe: Boolean(bins.ffprobe), ytdlp: Boolean(bins.ytdlp), python: Boolean(bins.python), hermes: Boolean(bins.hermes) },
      hermes: cli,
      whisper,
      resources,
      counts: getHealthCounts(db),
    });
    return true;
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    try {
      assertWithinDataQuota(dirs.dataDir, getConfig().server.maxDataBytes);
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    const maxBytes = getConfig().server.maxUploadBytes;
    let rawName = String(req.headers['x-filename'] || 'video.mp4');
    try { rawName = decodeURIComponent(rawName); } catch {}
    const ext = (path.extname(rawName) || '.mp4').toLowerCase();
    if (!ALLOWED_UPLOAD_EXTS.has(ext)) {
      throw new BadRequestError(`Unsupported video file type "${ext || '(none)'}". Allowed: ${[...ALLOWED_UPLOAD_EXTS].join(', ')}`);
    }
    const safeBase = safeSlug(path.basename(rawName, path.extname(rawName)), 'upload');
    const destPath = path.join(dirs.uploadsDir, `${crypto.randomUUID().slice(0, 8)}_${safeBase}${ext}`);

    let bytes = 0;
    let tooLarge = false;
    const rejectTooLarge = () => {
      removeFileSafeSync(destPath);
      throw new PayloadTooLargeError(`Upload exceeds the ${(maxBytes / (1024 * 1024)).toFixed(0)} MB limit. Raise CLIPSMITH_MAX_UPLOAD_BYTES to upload larger files.`);
    };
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
      if (tooLarge) rejectTooLarge();
      removeFileSafeSync(destPath);
      throw new BadRequestError(err?.message || 'Upload failed');
    }
    if (tooLarge) rejectTooLarge();

    const stat = fs.statSync(destPath);
    if (stat.size === 0) {
      removeFileSafeSync(destPath);
      throw new BadRequestError('Uploaded file was empty');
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
    if (!body.clip_id) throw new BadRequestError('clip_id is required');
    const clip = requireClip(db, body.clip_id);
    const decision = body.decision || 'metrics';
    if (!['approved', 'rejected', 'metrics'].includes(decision)) {
      throw new BadRequestError(`Invalid feedback decision "${decision}".`);
    }
    const views = parseMetric(body.views, 'views', { min: 0, max: Number.MAX_SAFE_INTEGER, integer: true });
    const retention_pct = parseMetric(body.retention_pct, 'retention_pct', { min: 0, max: 100 });
    const ctr_pct = parseMetric(body.ctr_pct, 'ctr_pct', { min: 0, max: 100 });
    const viewer_rating = parseMetric(body.viewer_rating, 'viewer_rating', { min: 1, max: 5, integer: true });
    if (body.notes != null && typeof body.notes !== 'string') throw new BadRequestError('notes must be a string');

    const updates = withTransaction(db, () => recordClipFeedbackAndLearn(db, clip, {
      decision, views, retention_pct, ctr_pct, viewer_rating, notes: body.notes || null,
    }));
    sendJson(res, 201, { ok: true, updates });
    return true;
  }

  if (pathname === '/api/feedback/import' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const items = Array.isArray(body.items) ? body.items : [];
    const jobClips = body.job_id ? requireJobBundle(db, body.job_id, { includeTranscript: false, includeRuns: false }).clips : [];
    const hookMap = new Map(jobClips.map(c => [String(c.hook || '').trim().toLowerCase(), c]));
    let imported = 0;
    let updates = 0;
    withTransaction(db, () => {
      for (const raw of items.slice(0, 500)) {
        const clip = raw?.clip_id ? (() => { try { return requireClip(db, raw.clip_id); } catch { return null; } })()
          : hookMap.get(String(raw?.hook || '').trim().toLowerCase()) || null;
        if (!clip) continue;
        const decision = ['approved', 'rejected', 'metrics'].includes(raw?.decision) ? raw.decision : 'metrics';
        updates += recordClipFeedbackAndLearn(db, clip, {
          decision,
          views: parseMetric(raw?.views, 'views', { min: 0, max: Number.MAX_SAFE_INTEGER, integer: true }),
          retention_pct: parseMetric(raw?.retention_pct, 'retention_pct', { min: 0, max: 100 }),
          ctr_pct: parseMetric(raw?.ctr_pct, 'ctr_pct', { min: 0, max: 100 }),
          viewer_rating: parseMetric(raw?.viewer_rating, 'viewer_rating', { min: 1, max: 5, integer: true }),
          notes: typeof raw?.notes === 'string' ? raw.notes : 'Imported batch metrics',
        });
        imported++;
      }
    });
    sendJson(res, 201, { ok: true, imported, updates });
    return true;
  }

  if (pathname === '/api/backup' && req.method === 'GET') {
    const backupsRoot = path.join(path.dirname(dirs.dataDir), 'clipsmith-backups');
    const items = [];
    if (fs.existsSync(backupsRoot)) {
      for (const entry of fs.readdirSync(backupsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const full = path.join(backupsRoot, entry.name);
        try {
          const { manifest } = validateBackupDir(full);
          items.push({ name: entry.name, path: full, manifest });
        } catch {}
      }
    }
    items.sort((a, b) => String(b.manifest?.createdAt || '').localeCompare(String(a.manifest?.createdAt || '')));
    sendJson(res, 200, { backupsRoot, backups: items.slice(0, 20) });
    return true;
  }

  if (pathname === '/api/backup' && req.method === 'POST') {
    const body = await readJsonBody(req).catch(() => ({}));
    const backupsRoot = path.join(path.dirname(dirs.dataDir), 'clipsmith-backups');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const destDir = path.join(backupsRoot, `backup-${stamp}`);
    try {
      const created = createDataBackup({
        dataDir: dirs.dataDir,
        destDir,
        includeUploads: body?.includeUploads !== false,
      });
      sendJson(res, 201, { ok: true, ...created });
    } catch (err) {
      throw new BadRequestError(err?.message || 'Backup creation failed');
    }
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
    const target = path.resolve(dirs.dataDir, pathname.slice('/media/'.length));
    if (!isPathInside(target, dirs.jobsDir)) throw new ForbiddenError('Forbidden media path');
    const parsed = parseClipArtifactFilename(path.basename(target));
    if (parsed && parsed.ext === 'mp4' && !parsed.isTemp && pathname.startsWith('/media/jobs/')) {
      const jobId = pathname.slice('/media/jobs/'.length).split('/')[0];
      const clipRow = db.prepare('SELECT id, render_status, render_path, render_checksum FROM clips WHERE job_id = ?').all(jobId)
        .find(row => path.basename(String(row.render_path || '')) === path.basename(target));
      if (clipRow && clipRow.render_status === 'rendered') {
        let stat = null;
        try { stat = fs.statSync(target); } catch {}
        const cacheKey = stat ? `${target}|${stat.mtimeMs}|${stat.size}` : null;
        if (!cacheKey || !MEDIA_INTEGRITY_OK.get(cacheKey)) {
          const integrity = await verifyStoredChecksum(clipRow);
          if (!integrity.ok) {
            updateClipRenderState(db, clipRow.id, { render_status: 'not_rendered', render_path: null, render_url: null, error_message: null });
            sendJson(res, 409, { error: 'Rendered output failed integrity check; re-render required.' });
            return true;
          }
          if (cacheKey) {
            if (MEDIA_INTEGRITY_OK.size > MEDIA_INTEGRITY_CACHE_LIMIT) MEDIA_INTEGRITY_OK.clear();
            MEDIA_INTEGRITY_OK.set(cacheKey, true);
          }
        }
      }
    }
    serveVideoFile(req, res, target);
    return true;
  }

  return false;
}
