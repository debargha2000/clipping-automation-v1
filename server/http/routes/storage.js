import fs from 'node:fs';
import path from 'node:path';
import { updateJob } from '../../db/repositories.js';
import { isPathInside, removeFileSafeSync } from '../../infra/process.js';
import { auditAllJobsStorage, auditJobStorageAndDrift, reconcileJobStorage } from '../../pipeline/reconcile.js';
import { readJsonBody, sendJson } from '../io.js';
import { assertJobIdle, requireJobBundle, requireUuid } from '../validators.js';

export async function handleStorageRoutes({ req, res, pathname, db, dirs }) {
  if (pathname === '/api/storage' && req.method === 'GET') {
    sendJson(res, 200, auditAllJobsStorage(db, { jobsDir: dirs.jobsDir, dataDir: dirs.dataDir }));
    return true;
  }

  const storageMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/storage$/);
  if (storageMatch && req.method === 'GET') {
    const jobId = requireUuid(storageMatch[1]);
    requireJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
    sendJson(res, 200, auditJobStorageAndDrift(db, jobId, { jobsDir: dirs.jobsDir }));
    return true;
  }

  const reconcileMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/reconcile$/);
  if (reconcileMatch && req.method === 'POST') {
    const jobId = requireUuid(reconcileMatch[1]);
    const bundle = requireJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
    assertJobIdle(bundle.job, 'Wait for the active/paused job pipeline to finish (or cancel it) before reconciling storage.');
    const body = await readJsonBody(req);
    const apply = body.apply !== false;
    const result = await reconcileJobStorage(db, jobId, {
      jobsDir: dirs.jobsDir,
      apply,
      adopt: body.adopt !== false,
      archiveOrphans: body.archiveOrphans !== false,
      repairMissing: body.repairMissing !== false,
      purgeArchive: body.purgeArchive === true,
    });

    let sourceDeleted = false;
    let sourceDeleteSkipped = null;
    if (apply && body.deleteSource === true && bundle.job.source_path) {
      const otherRefs = db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE source_path = ? AND id != ?').get(bundle.job.source_path, jobId).n;
      if (otherRefs > 0) {
        sourceDeleteSkipped = `Source is shared by ${otherRefs} other job(s).`;
      } else if (!isPathInside(bundle.job.source_path, path.join(dirs.jobsDir, jobId), dirs.uploadsDir)) {
        sourceDeleteSkipped = 'Source lies outside managed ClipSmith directories; skipped deletion.';
      } else if (fs.existsSync(bundle.job.source_path) && removeFileSafeSync(bundle.job.source_path)) {
        updateJob(db, jobId, { source_path: null });
        sourceDeleted = true;
      }
    }

    const after = sourceDeleted ? auditJobStorageAndDrift(db, jobId, { jobsDir: dirs.jobsDir }) : result.after;
    sendJson(res, 200, { ok: true, ...result, after, sourceDeleted, sourceDeleteSkipped });
    return true;
  }

  return false;
}
