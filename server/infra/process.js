import { execFile, spawn } from 'node:child_process';
export {
  getDiskFreeBytes,
  isPathInside,
  promoteRenderedFile,
  readJsonSafe,
  removeFileDeferred,
  removeFileSafeSync,
  renameWithRetrySync,
  writeFileAtomicSync,
} from './fs-ops.js';

/** Best-effort immediate termination of a child process and its descendant subtree. */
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
    let timeoutKind = null;
    let settled = false;
    const ms = Number(timeoutMs) || 0;
    const idleMs = Number(idleTimeoutMs) || 0;
    let totalTimer = null;
    let idleTimer = null;

    const killChild = () => { try { child.kill('SIGKILL'); } catch {} };
    const armIdle = () => {
      if (idleMs <= 0) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => { timeoutKind = 'idle'; killChild(); }, idleMs);
    };

    if (ms > 0) totalTimer = setTimeout(() => { timeoutKind = 'total'; killChild(); }, ms);
    armIdle();

    const clearTimers = () => {
      if (totalTimer) clearTimeout(totalTimer);
      if (idleTimer) clearTimeout(idleTimer);
    };

    child.stdout.on('data', chunk => {
      const str = chunk.toString('utf8');
      stdout += str;
      armIdle();
      onStdout?.(str);
    });

    child.stderr.on('data', chunk => {
      const str = chunk.toString('utf8');
      stderr = (stderr + str).slice(-256 * 1024);
      armIdle();
      onStderr?.(str);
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
      if (timeoutKind === 'total') return reject(new Error(`Process timed out after ${Math.round(ms / 1000)}s`));
      if (timeoutKind === 'idle') return reject(new Error(`Process produced no output for ${Math.round(idleMs / 1000)}s (idle timeout)`));
      resolve({ code: code ?? -1, stdout, stderr });
    });

    if (stdinText != null) child.stdin.write(stdinText);
    child.stdin.end();
  });
}
