import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';

/**
 * Best-effort immediate termination of a child process and its descendant subtree.
 */
export function killProcessTree(child) {
  if (!child) return;
  const pid = Number(child.pid || 0);
  try { child.kill('SIGKILL'); } catch {}
  if (process.platform === 'win32' && pid > 0) {
    try {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    } catch {}
  }
}

/**
 * Spawn a subprocess with streaming callbacks, optional total/idle timers,
 * bounded stderr retention, and cooperative cancellation hooks.
 */
export function runProcess(
  cmd,
  args,
  { stdinText = null, timeoutMs = 0, idleTimeoutMs = 0, cwd = undefined, env = undefined, onStdout = null, onStderr = null, onChild = null } = {}
) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      ...(env ? { env: { ...process.env, ...env } } : {}),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (onChild) {
      try { onChild(child); } catch {}
    }

    let stdout = '';
    let stderr = '';
    let timeoutKind = null; // 'total' | 'idle'
    let settled = false;

    const ms = Number(timeoutMs) || 0;
    const idleMs = Number(idleTimeoutMs) || 0;
    let totalTimer = null;
    let idleTimer = null;

    const killChild = () => {
      try { child.kill('SIGKILL'); } catch {}
    };
    const armIdle = () => {
      if (idleMs <= 0) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timeoutKind = 'idle';
        killChild();
      }, idleMs);
    };

    if (ms > 0) {
      totalTimer = setTimeout(() => {
        timeoutKind = 'total';
        killChild();
      }, ms);
    }
    armIdle();

    const clearTimers = () => {
      if (totalTimer) clearTimeout(totalTimer);
      if (idleTimer) clearTimeout(idleTimer);
    };

    child.stdout.on('data', chunk => {
      const str = chunk.toString('utf8');
      stdout += str;
      armIdle();
      if (onStdout) onStdout(str);
    });

    child.stderr.on('data', chunk => {
      const str = chunk.toString('utf8');
      // Keep only a bounded tail so FFmpeg progress never grows memory unboundedly.
      stderr = (stderr + str).slice(-256 * 1024);
      armIdle();
      if (onStderr) onStderr(str);
    });

    child.stdin.on('error', () => {});
    child.on('error', err => {
      clearTimers();
      if (settled) return;
      settled = true;
      reject(err);
    });
    child.on('close', code => {
      clearTimers();
      if (settled) return;
      settled = true;
      if (timeoutKind === 'total') {
        reject(new Error(`Process timed out after ${Math.round(ms / 1000)}s`));
        return;
      }
      if (timeoutKind === 'idle') {
        reject(new Error(`Process produced no output for ${Math.round(idleMs / 1000)}s (idle timeout)`));
        return;
      }
      resolve({ code: code ?? -1, stdout, stderr });
    });

    if (stdinText != null) {
      child.stdin.write(stdinText);
    }
    child.stdin.end();
  });
}

/**
 * Atomic file rename with backoff on transient Windows EPERM/EBUSY file locks.
 */
export function renameWithRetrySync(src, dest, attempts = 8) {
  for (let i = 0; i < attempts; i++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      if ((err?.code === 'EPERM' || err?.code === 'EBUSY') && i < attempts - 1) {
        const until = Date.now() + 120 * (i + 1);
        while (Date.now() < until) {}
        continue;
      }
      throw err;
    }
  }
}

function isTransientFsLock(err) {
  return err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES';
}

const waitMs = ms => new Promise(r => setTimeout(r, ms));

/**
 * Non-blocking best-effort deletion with backoff for locked temp or superseded Windows files.
 */
export async function removeFileDeferred(filePath, { attempts = 6, delayBaseMs = 120 } = {}) {
  if (!filePath) return false;
  for (let i = 0; i < attempts; i++) {
    try {
      await fs.promises.unlink(filePath);
      return true;
    } catch (err) {
      if (err?.code === 'ENOENT') return true;
      if (isTransientFsLock(err) && i < attempts - 1) {
        await waitMs(Math.min(800, delayBaseMs * (i + 1)));
        continue;
      }
      return false;
    }
  }
  return false;
}

/**
 * Non-blocking Windows-safe promotion of a rendered .tmp media file to its final path.
 * Retries transient locks on both source and destination, falls back to copy+deferred unlink,
 * and promotes to a unique versioned destination filename if the target path remains held open.
 */
export async function promoteRenderedFile(src, dest, { attempts = 8, retryDelayBaseMs = 100, onPromoted = null } = {}) {
  let attemptsUsed = 0;
  const lockCodes = new Set();
  const trackErr = err => { if (err?.code) lockCodes.add(err.code); };
  const backoff = step => waitMs(Math.min(600, retryDelayBaseMs * (step + 1)));

  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    attemptsUsed++;
    try {
      await fs.promises.rename(src, dest);
      onPromoted?.({ finalPath: dest, attemptsUsed, strategy: 'rename', lockCodes: [...lockCodes] });
      return dest;
    } catch (err) {
      lastErr = err;
      trackErr(err);
      if (!isTransientFsLock(err)) break;
      if (i < attempts - 1) await backoff(i);
    }
  }

  for (let i = 0; i < Math.min(4, attempts); i++) {
    attemptsUsed++;
    try {
      await fs.promises.copyFile(src, dest);
      void removeFileDeferred(src, { attempts: 6, delayBaseMs: retryDelayBaseMs });
      onPromoted?.({ finalPath: dest, attemptsUsed, strategy: 'copy', lockCodes: [...lockCodes] });
      return dest;
    } catch (err) {
      lastErr = err;
      trackErr(err);
      if (!isTransientFsLock(err) || i === Math.min(4, attempts) - 1) break;
      await backoff(i);
    }
  }

  const ext = path.extname(dest) || '.mp4';
  const base = path.basename(dest, ext);
  const altDest = path.join(path.dirname(dest), `${base}-${Date.now()}${ext}`);
  for (let i = 0; i < attempts; i++) {
    attemptsUsed++;
    try {
      await fs.promises.rename(src, altDest);
      onPromoted?.({ finalPath: altDest, attemptsUsed, strategy: 'versioned-rename', lockCodes: [...lockCodes] });
      return altDest;
    } catch (err) {
      lastErr = err;
      trackErr(err);
      if (isTransientFsLock(err)) {
        try {
          attemptsUsed++;
          await fs.promises.copyFile(src, altDest);
          void removeFileDeferred(src, { attempts: 6, delayBaseMs: retryDelayBaseMs });
          onPromoted?.({ finalPath: altDest, attemptsUsed, strategy: 'versioned-copy', lockCodes: [...lockCodes] });
          return altDest;
        } catch (copyErr) {
          lastErr = copyErr;
          trackErr(copyErr);
          if (i < attempts - 1) {
            await backoff(i);
            continue;
          }
        }
      }
      break;
    }
  }

  const codeList = [...lockCodes].join(', ') || lastErr?.code || 'ERR';
  const wrapped = new Error(
    `Failed to promote ${src} -> ${dest} after ${attemptsUsed} attempt(s) [${codeList}]: ${lastErr?.message || lastErr}`
  );
  wrapped.code = lastErr?.code;
  wrapped.promotionContext = { src, dest, attemptsUsed, lockCodes: [...lockCodes] };
  throw wrapped;
}
