import { updateClipRenderState, updateJob } from '../db/repositories.js';
import { computeFileSha256 } from '../infra/fs-cache.js';
import { killProcessTree } from '../infra/process.js';
import { isReusableRenderedOutput } from './rendered-output-check.js';
import { computeResourcePlan } from './resources.js';

const WAIT_QUEUE = [];
const ACTIVE = new Map(); // jobId -> { child, children, cancelled, pauseRequested, done, resolveDone }
let _pumping = false;
let _renderWaiters = [];
let _activeRenderCount = 0;
let _pipelineExecutor = null;

export const ACTIVE_CLIP_RENDERS = new Set();

export function setPipelineExecutor(fn) {
  _pipelineExecutor = fn;
}

export function isJobActive(jobId) {
  return ACTIVE.has(jobId) || WAIT_QUEUE.some(item => item.jobId === jobId);
}

/**
 * Drain WAIT_QUEUE and pause (default) or abort all active pipeline child processes on shutdown.
 */
export async function abortActiveQueue({ timeoutMs = 4000, mode = 'pause' } = {}) {
  WAIT_QUEUE.length = 0;
  const activeDones = [];
  for (const entry of ACTIVE.values()) {
    if (mode === 'cancel') entry.cancelled = true;
    else entry.pauseRequested = true;
    killActiveChildren(entry);
    activeDones.push(entry.done);
  }
  if (activeDones.length === 0) return;
  await Promise.race([
    Promise.allSettled(activeDones),
    new Promise(r => setTimeout(r, timeoutMs)),
  ]);
}

function releaseRenderSlot() {
  _activeRenderCount = Math.max(0, _activeRenderCount - 1);
  const next = _renderWaiters.shift();
  if (next) next();
}

export async function serializeRenderTask(fn) {
  const plan = await computeResourcePlan({ activeJobs: Math.max(1, ACTIVE.size), activeRenders: _activeRenderCount });
  const limit = Math.max(1, plan.renderWorkers || 1);
  if (_activeRenderCount >= limit) {
    await new Promise(resolve => _renderWaiters.push(resolve));
  }
  _activeRenderCount++;
  try {
    return await fn(plan);
  } finally {
    releaseRenderSlot();
  }
}

export async function runWithConcurrencyPool(items, concurrency, worker) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const cap = Math.max(1, Math.min(list.length, Number(concurrency) || 1));
  const results = new Array(list.length);
  let nextIdx = 0;
  await Promise.all(
    Array.from({ length: cap }, async () => {
      while (nextIdx < list.length) {
        const idx = nextIdx++;
        results[idx] = await worker(list[idx], idx);
      }
    })
  );
  return results;
}

function killActiveChildren(active) {
  if (!active) return;
  killProcessTree(active.child);
  if (active.children) {
    for (const c of active.children) killProcessTree(c);
  }
}

function stopQueuedOrActive(db, jobId, { queuedStatus, queuedErr = null, flag }) {
  const qi = WAIT_QUEUE.findIndex(item => item.jobId === jobId);
  if (qi !== -1) {
    WAIT_QUEUE.splice(qi, 1);
    updateJob(db, jobId, { status: queuedStatus, error_message: queuedErr });
    return { ok: true, where: 'queued', done: Promise.resolve() };
  }
  const active = ACTIVE.get(jobId);
  if (active) {
    active[flag] = true;
    killActiveChildren(active);
    return { ok: true, where: 'active', done: active.done };
  }
  return null;
}

/**
 * Pause a queued or running job while preserving downloaded .part files and stage checkpoints.
 */
export function pauseJob(db, jobId) {
  return stopQueuedOrActive(db, jobId, { queuedStatus: 'paused', flag: 'pauseRequested' }) || { ok: false, where: null, done: Promise.resolve() };
}

/**
 * Cancel a queued or running job. Returns { ok, where, done } where `done`
 * resolves once the active pipeline unwinds cleanly.
 */
export function cancelJob(db, jobId) {
  const stopped = stopQueuedOrActive(db, jobId, {
    queuedStatus: 'cancelled',
    queuedErr: 'Cancelled by user before it started.',
    flag: 'cancelled',
  });
  if (stopped) return stopped;
  const row = db.prepare('SELECT status FROM jobs WHERE id = ?').get(jobId);
  if (row?.status === 'paused') {
    db.prepare(`
      UPDATE pipeline_stages SET status = 'failed', error = 'Cancelled by user'
      WHERE job_id = ? AND status = 'paused'
    `).run(jobId);
    updateJob(db, jobId, { status: 'cancelled', error_message: 'Cancelled by user.' });
    return { ok: true, where: 'paused', done: Promise.resolve() };
  }
  return { ok: false, where: null, done: Promise.resolve() };
}

export function recoverInterruptedJobs(db) {
  const now = new Date().toISOString();
  const stuck = db.prepare(`SELECT id, current_stage FROM jobs WHERE status = 'processing'`).all();
  for (const j of stuck) {
    db.prepare(`
      UPDATE pipeline_stages
      SET status = 'paused',
          error = NULL,
          note = CASE WHEN TRIM(COALESCE(note, '')) = '' THEN 'Paused after server/PC restart — click Play to resume.' ELSE note END,
          finished_at = ?
      WHERE job_id = ? AND status = 'running'
    `).run(now, j.id);
    updateJob(db, j.id, {
      status: 'paused',
      error_message: null,
    });
  }
  db.prepare(`
    UPDATE clips
    SET render_status = CASE WHEN render_path IS NOT NULL THEN 'rendered' ELSE 'not_rendered' END,
        error_message = NULL
    WHERE render_status = 'rendering'
  `).run();
  return db.prepare(`SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at ASC`).all().map(r => r.id);
}

/**
 * Re-verify rendered outputs recorded in the DB (probe + stored checksum when present).
 * Clips failing integrity are demoted to not_rendered so they are re-rendered instead of served.
 * Legacy clips that pass the probe but have no stored checksum get one backfilled.
 */
export async function verifyRecoveredRenderedOutputs(db, { concurrency = 4 } = {}) {
  const rows = db.prepare(`
    SELECT id, render_path, render_checksum, duration_sec
    FROM clips
    WHERE render_status = 'rendered' AND render_path IS NOT NULL
  `).all();
  let verified = 0;
  let demoted = 0;
  let backfilled = 0;
  await runWithConcurrencyPool(rows, concurrency, async row => {
    const result = await isReusableRenderedOutput({
      render_status: 'rendered',
      render_path: row.render_path,
      duration_sec: row.duration_sec,
      render_checksum: row.render_checksum,
    });
    if (result.ok) {
      verified++;
      if (!row.render_checksum) {
        try {
          const checksum = await computeFileSha256(row.render_path);
          updateClipRenderState(db, row.id, { render_checksum: checksum });
          backfilled++;
        } catch {
          // Hash or persistence failed (e.g. DB closing during shutdown); retry on the next sweep.
        }
      }
      return;
    }
    try {
      updateClipRenderState(db, row.id, {
        render_status: 'not_rendered', render_path: null, render_url: null, error_message: null,
      });
      demoted++;
    } catch {
      // DB may be closing during shutdown; the next render-stage reuse check will also catch this.
    }
  });
  return { checked: rows.length, verified, demoted, backfilled };
}

export function getQueueDepth() {
  return { active: ACTIVE.size, waiting: WAIT_QUEUE.length, activeRenders: _activeRenderCount };
}

export function enqueueJob(db, jobId, { fromStage = null, resume = false } = {}) {
  if (isJobActive(jobId)) return false;
  WAIT_QUEUE.push({ jobId, fromStage, resume: Boolean(resume) });
  void drainQueue(db);
  return true;
}

async function drainQueue(db) {
  if (_pumping) return;
  _pumping = true;
  try {
    const plan = await computeResourcePlan();
    const maxJobs = Math.max(1, plan.jobConcurrency || 1);
    while (WAIT_QUEUE.length > 0 && ACTIVE.size < maxJobs) {
      const next = WAIT_QUEUE.shift();
      let resolveDone;
      const done = new Promise(r => { resolveDone = r; });
      const active = { child: null, children: new Set(), cancelled: false, pauseRequested: false, done, resolveDone };
      ACTIVE.set(next.jobId, active);

      void (async () => {
        try {
          if (!_pipelineExecutor) throw new Error('Pipeline executor is not registered');
          await _pipelineExecutor(db, next.jobId, { fromStage: next.fromStage, resume: next.resume, active });
        } catch (err) {
          console.error(`[pipeline] job ${next.jobId} crashed outside stage handling:`, err);
        } finally {
          ACTIVE.delete(next.jobId);
          resolveDone();
          if (WAIT_QUEUE.length > 0) void drainQueue(db);
        }
      })();
    }
  } finally {
    _pumping = false;
  }
}
