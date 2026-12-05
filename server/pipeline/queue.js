import { updateJob } from '../db/repositories.js';

const WAIT_QUEUE = [];
const ACTIVE = new Map(); // jobId -> { child, cancelled, done, resolveDone }
let _processing = false;
let _renderChain = Promise.resolve();
let _pipelineExecutor = null;

export const ACTIVE_CLIP_RENDERS = new Set();

export function setPipelineExecutor(fn) {
  _pipelineExecutor = fn;
}

export function isJobActive(jobId) {
  return ACTIVE.has(jobId) || WAIT_QUEUE.some(item => item.jobId === jobId);
}

export function isClipRendering(clipId) {
  return ACTIVE_CLIP_RENDERS.has(clipId);
}

export function getQueueStats() {
  return { queued: WAIT_QUEUE.length, active: ACTIVE.size };
}

/**
 * Drain WAIT_QUEUE and abort all active pipeline child processes on shutdown.
 */
export async function abortActiveQueue({ timeoutMs = 4000 } = {}) {
  WAIT_QUEUE.length = 0;
  const activeDones = [];
  for (const entry of ACTIVE.values()) {
    entry.cancelled = true;
    try { entry.child?.kill('SIGKILL'); } catch {}
    activeDones.push(entry.done);
  }
  if (activeDones.length === 0) return;
  await Promise.race([
    Promise.allSettled(activeDones),
    new Promise(r => setTimeout(r, timeoutMs)),
  ]);
}

export function serializeRenderTask(fn) {
  const next = _renderChain.then(() => fn(), () => fn());
  _renderChain = next.catch(() => {});
  return next;
}

/**
 * Cancel a queued or running job. Returns { ok, where, done } where `done`
 * resolves once the active pipeline unwinds cleanly.
 */
export function cancelJob(db, jobId) {
  const qi = WAIT_QUEUE.findIndex(item => item.jobId === jobId);
  if (qi !== -1) {
    WAIT_QUEUE.splice(qi, 1);
    updateJob(db, jobId, {
      status: 'cancelled',
      error_message: 'Cancelled by user before it started.',
    });
    return { ok: true, where: 'queued', done: Promise.resolve() };
  }
  const active = ACTIVE.get(jobId);
  if (active) {
    active.cancelled = true;
    try { active.child?.kill('SIGKILL'); } catch {}
    return { ok: true, where: 'active', done: active.done };
  }
  return { ok: false, where: null, done: Promise.resolve() };
}

export function recoverInterruptedJobs(db) {
  const now = new Date().toISOString();
  const stuck = db.prepare(`SELECT id, current_stage FROM jobs WHERE status = 'processing'`).all();
  for (const j of stuck) {
    db.prepare(`
      UPDATE pipeline_stages
      SET status = 'failed', error = 'Interrupted by server restart', finished_at = ?
      WHERE job_id = ? AND status = 'running'
    `).run(now, j.id);
    updateJob(db, j.id, {
      status: 'failed',
      error_message: 'Job interrupted by server restart. Click Retry to resume from the failed stage.',
    });
  }
  db.prepare(`
    UPDATE clips
    SET render_status = CASE WHEN render_path IS NOT NULL THEN 'rendered' ELSE 'failed' END,
        error_message = CASE WHEN render_path IS NOT NULL THEN NULL ELSE 'Interrupted by server restart' END
    WHERE render_status = 'rendering'
  `).run();
  return db.prepare(`SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at ASC`).all().map(r => r.id);
}

export function enqueueJob(db, jobId, { fromStage = null } = {}) {
  if (isJobActive(jobId)) return false;
  WAIT_QUEUE.push({ jobId, fromStage });
  void drainQueue(db);
  return true;
}

async function drainQueue(db) {
  if (_processing) return;
  _processing = true;
  try {
    while (WAIT_QUEUE.length > 0) {
      const next = WAIT_QUEUE.shift();
      let resolveDone;
      const done = new Promise(r => { resolveDone = r; });
      const active = { child: null, cancelled: false, done, resolveDone };
      ACTIVE.set(next.jobId, active);
      try {
        if (!_pipelineExecutor) throw new Error('Pipeline executor is not registered');
        await _pipelineExecutor(db, next.jobId, { fromStage: next.fromStage, active });
      } catch (err) {
        console.error(`[pipeline] job ${next.jobId} crashed outside stage handling:`, err);
      } finally {
        ACTIVE.delete(next.jobId);
        resolveDone();
      }
    }
  } finally {
    _processing = false;
    if (WAIT_QUEUE.length > 0) void drainQueue(db);
  }
}
