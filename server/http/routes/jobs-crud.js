import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../../config.js';
import { createJobRecord, listJobs } from '../../db/repositories.js';
import { assertWithinDataQuota } from '../../infra/storage-guard.js';
import { isPathInside, removeFileSafeSync } from '../../infra/process.js';
import { cancelJob, enqueueJob } from '../../pipeline/queue.js';
import { loadSignalsOverview } from '../../pipeline/signals.js';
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
    sendJson(res, 200, listJobs(db));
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
    const bundle = createJobRecord(db, input);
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
    db.prepare('DELETE FROM jobs WHERE id = ?').run(jobId);
    if (existingJob?.source_type === 'file' && isPathInside(existingJob.source_path, dirs.uploadsDir)) {
      removeFileSafeSync(existingJob.source_path);
    }
    const jobDir = path.resolve(path.join(dirs.jobsDir, jobId));
    if (isPathInside(jobDir, dirs.jobsDir) && fs.existsSync(jobDir)) {
      fs.rmSync(jobDir, { recursive: true, force: true });
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
