import fs from 'node:fs';
import path from 'node:path';
import { createJobRecord, listJobs } from '../../db/repositories.js';
import { cancelJob, enqueueJob } from '../../pipeline/queue.js';
import { loadSignalsOverview } from '../../pipeline/signals.js';
import { readJsonBody, sendJson } from '../io.js';
import { parseCreateJobInput, requireJobBundle, requireUuid } from '../validators.js';

export async function handleJobCrudRoutes({ req, res, reqUrl, pathname, db, dirs, disableWorker, coordinator }) {
  if (pathname === '/api/jobs' && req.method === 'GET') {
    const id = reqUrl.searchParams.get('id');
    if (id) {
      const bundle = requireJobBundle(db, id, { includeWords: false });
      sendJson(res, 200, { ...bundle, signals: loadSignalsOverview(dirs.jobsDir, id) });
      return true;
    }
    sendJson(res, 200, listJobs(db));
    return true;
  }

  const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
  if (jobMatch && req.method === 'GET') {
    const bundle = requireJobBundle(db, jobMatch[1], { includeWords: false });
    sendJson(res, 200, { ...bundle, signals: loadSignalsOverview(dirs.jobsDir, jobMatch[1]) });
    return true;
  }

  if (pathname === '/api/jobs' && req.method === 'POST') {
    const body = await readJsonBody(req);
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
    if (existingJob?.source_type === 'file' && existingJob.source_path) {
      const rp = path.resolve(existingJob.source_path);
      if (rp.startsWith(path.resolve(dirs.uploadsDir) + path.sep)) {
        try { fs.unlinkSync(rp); } catch {}
      }
    }
    const jobDir = path.resolve(path.join(dirs.jobsDir, jobId));
    if (jobDir.startsWith(path.resolve(dirs.jobsDir) + path.sep) && fs.existsSync(jobDir)) {
      fs.rmSync(jobDir, { recursive: true, force: true });
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
