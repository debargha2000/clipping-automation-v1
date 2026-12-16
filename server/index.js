import { createApp } from './app.js';
import { getConfig } from './config.js';
import { closeDb, getDb } from './db.js';
import { probeHermesCli } from './hermes.js';
import { pruneJobArchives, pruneStaleTempFiles } from './infra/storage-guard.js';
import { getDataDirs } from './paths.js';
import { abortActiveQueue, enqueueJob, recoverInterruptedJobs, verifyRecoveredRenderedOutputs } from './pipeline.js';
import { drainSocialQueueForShutdown, startSocialScheduler } from './social/queue.js';
import { syncPublishedTargetMetrics } from './social/feedback.js';
import { pruneExpiredStagedObjects } from './social/upload.js';

const { port, host } = getConfig().server;

const db = getDb();
const requeueIds = recoverInterruptedJobs(db);
for (const jobId of requeueIds) enqueueJob(db, jobId);
void verifyRecoveredRenderedOutputs(db)
  .then(report => {
    if (report.demoted > 0 || report.backfilled > 0) {
      const parts = [];
      if (report.demoted > 0) parts.push(`demoted ${report.demoted}/${report.checked} clip(s) for re-render`);
      if (report.backfilled > 0) parts.push(`backfilled ${report.backfilled} checksum(s)`);
      console.log(`[clipsmith] Rendered-output integrity sweep ${parts.join(' and ')}.`);
    }
  })
  .catch(err => console.error('[clipsmith] Rendered-output integrity sweep failed:', err?.message || err));
void probeHermesCli();
startSocialScheduler(db);

const storageCfg = getConfig().server;
if (storageCfg.archiveRetentionDays > 0 || storageCfg.tempRetentionHours > 0) {
  const pruneTimer = setTimeout(() => {
    try {
      const { jobsDir } = getDataDirs();
      const protectedJobIds = new Set(
        db.prepare("SELECT id FROM jobs WHERE status IN ('queued', 'processing', 'paused')").all().map(r => r.id)
      );
      const archives = pruneJobArchives(jobsDir, { retentionMs: storageCfg.archiveRetentionDays * 86_400_000 });
      const temps = pruneStaleTempFiles(jobsDir, {
        maxAgeMs: storageCfg.tempRetentionHours * 3_600_000,
        protectedJobIds,
      });
      if (archives.removedDirs > 0 || temps.removedFiles > 0) {
        console.log(`[clipsmith] Storage pruning removed ${archives.removedDirs} archive dir(s) and ${temps.removedFiles} stale temp file(s).`);
      }
      void pruneExpiredStagedObjects(db)
        .then(r => { if (r.deleted > 0) console.log(`[clipsmith] Removed ${r.deleted} expired S3/R2 staged clip(s).`); })
        .catch(() => {});
    } catch (err) {
      console.error('[clipsmith] Storage pruning failed:', err?.message || err);
    }
  }, 1000);
  pruneTimer.unref?.();
}

const s3PruneInterval = setInterval(() => {
  void pruneExpiredStagedObjects(db).catch(() => {});
  if (getConfig().social.enabled) void syncPublishedTargetMetrics(db).catch(() => {});
}, 4 * 3_600_000);
s3PruneInterval.unref?.();

const server = createApp();
server.listen(port, host, () => {
  console.log(`[clipsmith] API + worker listening at http://${host}:${port}`);
  const isLoopback = host === '127.0.0.1' || host === '::1' || host === 'localhost';
  if (!isLoopback && !storageCfg.token) {
    console.warn('[clipsmith] WARNING: Non-loopback host bound without CLIPSMITH_TOKEN. Set CLIPSMITH_TOKEN in .env before exposing beyond localhost.');
  }
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[clipsmith] Received ${signal}, shutting down gracefully...`);
  const forceExitTimer = setTimeout(() => process.exit(0), 5000);
  forceExitTimer.unref();

  try {
    server.coordinator?.abortAllRenders?.();
    await new Promise(resolve => {
      server.close(() => resolve());
      server.closeIdleConnections?.();
    });
    await abortActiveQueue({ mode: 'pause', timeoutMs: 3000 });
    await drainSocialQueueForShutdown();
    closeDb();
  } catch (err) {
    console.error('[clipsmith] Error during shutdown:', err);
  }
  process.exit(0);
}

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
