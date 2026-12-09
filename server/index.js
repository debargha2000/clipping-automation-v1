import { createApp } from './app.js';
import { getConfig } from './config.js';
import { closeDb, getDb } from './db.js';
import { probeHermesCli } from './hermes.js';
import { pruneJobArchives, pruneStaleTempFiles } from './infra/storage-guard.js';
import { getDataDirs } from './paths.js';
import { abortActiveQueue, enqueueJob, recoverInterruptedJobs, verifyRecoveredRenderedOutputs } from './pipeline.js';

const { port, host } = getConfig().server;

const db = getDb();
const requeueIds = recoverInterruptedJobs(db);
for (const jobId of requeueIds) enqueueJob(db, jobId);
void verifyRecoveredRenderedOutputs(db)
  .then(report => {
    if (report.demoted > 0) console.log(`[clipsmith] Rendered-output integrity sweep demoted ${report.demoted}/${report.checked} clip(s) for re-render.`);
  })
  .catch(err => console.error('[clipsmith] Rendered-output integrity sweep failed:', err?.message || err));
void probeHermesCli();

const storageCfg = getConfig().server;
if (storageCfg.archiveRetentionDays > 0 || storageCfg.tempRetentionHours > 0) {
  const pruneTimer = setTimeout(() => {
    try {
      const { jobsDir } = getDataDirs();
      const archives = pruneJobArchives(jobsDir, { retentionMs: storageCfg.archiveRetentionDays * 86_400_000 });
      const temps = pruneStaleTempFiles(jobsDir, { maxAgeMs: storageCfg.tempRetentionHours * 3_600_000 });
      if (archives.removedDirs > 0 || temps.removedFiles > 0) {
        console.log(`[clipsmith] Storage pruning removed ${archives.removedDirs} archive dir(s) and ${temps.removedFiles} stale temp file(s).`);
      }
    } catch (err) {
      console.error('[clipsmith] Storage pruning failed:', err?.message || err);
    }
  }, 1000);
  pruneTimer.unref?.();
}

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
    closeDb();
  } catch (err) {
    console.error('[clipsmith] Error during shutdown:', err);
  }
  process.exit(0);
}

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
