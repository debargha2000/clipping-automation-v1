import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../../config.js';
import { createJobRecord, listJobs } from '../../db/repositories.js';
import { assertWithinDataQuota } from '../../infra/storage-guard.js';
import { isPathInside, removeFileSafeSync } from '../../infra/process.js';
import { cancelJob, enqueueJob } from '../../pipeline/queue.js';
import { loadSignalsOverview } from '../../pipeline/signals.js';
import { cleanupStagedObjectIfUnused } from '../../social/upload.js';
import { BadRequestError } from '../errors.js';
import { readJsonBody, sendJson } from '../io.js';
import { parseCreateJobInput, requireJobBundle, requireUuid } from '../validators.js';

export async function handleJobCrudRoutes({ req, res, reqUrl, pathname, db, dirs, disableWorker, coordinator }) {
  if (pathname === '/api/jobs' && req.method === 'GET') {
    const id = reqUrl.searchParams.get('id');
    if (id) {
      const jobId = requireUuid(id);
      const bundle = requireJobBundle(db, jobId, { includeWords: true });
      sendJson(res, 200, { ...bundle, signals: loadSignalsOverview(dirs.jobsDir, jobId) });
      return true;
    }
    const wsId = reqUrl.searchParams.get('workspace_id') || req.headers['x-workspace-id'] || null;
    sendJson(res, 200, listJobs(db, { workspaceId: wsId ? String(wsId) : null }));
    return true;
  }

  const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
  if (jobMatch && req.method === 'GET') {
    const jobId = requireUuid(jobMatch[1]);
    const bundle = requireJobBundle(db, jobId, { includeWords: true });
    sendJson(res, 200, { ...bundle, signals: loadSignalsOverview(dirs.jobsDir, jobId) });
    return true;
  }

  if (pathname === '/api/jobs' && req.method === 'POST') {
    const body = await readJsonBody(req);
    try {
      assertWithinDataQuota(dirs.dataDir, getConfig().server.maxDataBytes);
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    const input = parseCreateJobInput(body, dirs);
    const wsId = body.workspace_id || req.headers['x-workspace-id'] || null;
    const bundle = createJobRecord(db, { ...input, ...(wsId ? { workspace_id: String(wsId) } : {}) });
    if (!disableWorker) enqueueJob(db, bundle.job.id);
    sendJson(res, 201, { id: bundle.job.id, job: bundle.job });
    return true;
  }

  if ((pathname === '/api/jobs' || jobMatch) && req.method === 'DELETE') {
    const body = pathname === '/api/jobs' ? await readJsonBody(req) : {};
    const jobId = requireUuid(jobMatch ? jobMatch[1] : body.id, 'A valid job id is required');
    coordinator.abortJobRenders(jobId);
    await coordinator.waitForJobRenders(jobId);
    const cancelResult = cancelJob(db, jobId);
    if (cancelResult.where === 'active') {
      await Promise.race([cancelResult.done, new Promise(r => setTimeout(r, 5000))]);
    }
    const existingJob = db.prepare('SELECT source_type, source_path FROM jobs WHERE id = ?').get(jobId);
    const stagedTargets = db.prepare('SELECT id, public_object_key FROM publish_targets WHERE job_id = ? AND public_object_key IS NOT NULL').all(jobId);
    db.prepare('DELETE FROM jobs WHERE id = ?').run(jobId);
    for (const st of stagedTargets) {
      await cleanupStagedObjectIfUnused(db, st).catch(() => {});
    }
    if (existingJob?.source_type === 'file' && existingJob.source_path && isPathInside(existingJob.source_path, dirs.uploadsDir)) {
      const refCount = db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE source_path = ?').get(existingJob.source_path)?.n || 0;
      if (refCount === 0) removeFileSafeSync(existingJob.source_path);
    }
    const jobDir = path.resolve(path.join(dirs.jobsDir, jobId));
    if (isPathInside(jobDir, dirs.jobsDir) && fs.existsSync(jobDir)) {
      try { fs.rmSync(jobDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
