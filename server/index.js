import { createApp } from './app.js';
import { getConfig } from './config.js';
import { closeDb, getDb } from './db.js';
import { probeHermesCli } from './hermes.js';
import { abortActiveQueue, enqueueJob, recoverInterruptedJobs } from './pipeline.js';

const { port, host } = getConfig().server;

const db = getDb();
const requeueIds = recoverInterruptedJobs(db);
for (const jobId of requeueIds) enqueueJob(db, jobId);
void probeHermesCli();

const server = createApp();
server.listen(port, host, () => {
  console.log(`[clipsmith] API + worker listening at http://${host}:${port}`);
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
