import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../../config.js';
import { withTransaction } from '../../db/connection.js';
import { listFeedbackEntries, updateClipRenderState } from '../../db/repositories.js';
import { recordClipFeedbackAndLearn } from '../../hermes/memory.js';
import { createDataBackup, validateBackupDir } from '../../infra/backup.js';
import { assertWithinDataQuota } from '../../infra/storage-guard.js';
import { isPathInside } from '../../infra/process.js';
import { runHealthChecks } from '../../infra/health.js';
import { parseClipArtifactFilename } from '../../pipeline/reconcile-fs.js';
import { verifyStoredChecksum } from '../../pipeline/rendered-output-check.js';
import { BadRequestError, ForbiddenError } from '../errors.js';
import { readJsonBody, sendJson, serveVideoFile } from '../io.js';
import { streamVerifiedUpload } from '../upload-guard.js';
import { requireClip, requireJobBundle } from '../validators.js';

// Bounded LRU of positive /media integrity verdicts + singleflight promise dedupe for concurrent Range requests.
const MEDIA_INTEGRITY_OK = new Map();
const MEDIA_INTEGRITY_INFLIGHT = new Map();
const MEDIA_INTEGRITY_CACHE_LIMIT = 512;

function cacheMediaIntegrityOk(key) {
  if (MEDIA_INTEGRITY_OK.has(key)) MEDIA_INTEGRITY_OK.delete(key);
  MEDIA_INTEGRITY_OK.set(key, true);
  while (MEDIA_INTEGRITY_OK.size > MEDIA_INTEGRITY_CACHE_LIMIT) {
    const oldest = MEDIA_INTEGRITY_OK.keys().next().value;
    if (oldest === undefined) break;
    MEDIA_INTEGRITY_OK.delete(oldest);
  }
}

async function verifyClipIntegrityDeduped(clipRow, cacheKey) {
  if (cacheKey && MEDIA_INTEGRITY_OK.has(cacheKey)) {
    cacheMediaIntegrityOk(cacheKey);
    return { ok: true };
  }
  const flightKey = cacheKey || clipRow.id;
  if (MEDIA_INTEGRITY_INFLIGHT.has(flightKey)) {
    return MEDIA_INTEGRITY_INFLIGHT.get(flightKey);
  }
  const p = verifyStoredChecksum(clipRow)
    .then(res => {
      if (res.ok && cacheKey) cacheMediaIntegrityOk(cacheKey);
      return res;
    })
    .finally(() => MEDIA_INTEGRITY_INFLIGHT.delete(flightKey));
  MEDIA_INTEGRITY_INFLIGHT.set(flightKey, p);
  return p;
}

function parseMetric(value, field, { min, max, integer = false }) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    throw new BadRequestError(`${field} must be a number between ${min} and ${max}${integer ? ' (whole number)' : ''}`);
  }
  return n;
}

export async function handleSystemRoutes({ req, res, pathname, db, dirs }) {
  if (pathname === '/api/health' && req.method === 'GET') {
    const health = await runHealthChecks({ db });
    const statusCode = health.status === 'unhealthy' ? 503 : 200;
    sendJson(res, statusCode, health);
    return true;
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    try {
      assertWithinDataQuota(dirs.dataDir, getConfig().server.maxDataBytes);
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    const uploaded = await streamVerifiedUpload(req, dirs.uploadsDir);
    sendJson(res, 201, { file_path: uploaded.filePath, filename: uploaded.filename, size: uploaded.size });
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
        const integrity = await verifyClipIntegrityDeduped(clipRow, cacheKey);
        if (!integrity.ok) {
          updateClipRenderState(db, clipRow.id, { render_status: 'not_rendered', render_path: null, render_url: null, error_message: null });
          sendJson(res, 409, { error: 'Rendered output failed integrity check; re-render required.' });
          return true;
        }
      }
    }
    serveVideoFile(req, res, target);
    return true;
  }

  return false;
}
