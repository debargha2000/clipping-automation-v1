import fs from 'node:fs';
import { spawn } from 'node:child_process';

/**
 * Spawn a subprocess with streaming callbacks, optional total/idle timers,
 * bounded stderr retention, and cooperative cancellation hooks.
 */
export function runProcess(
  cmd,
  args,
  { stdinText = null, timeoutMs = 0, idleTimeoutMs = 0, cwd = undefined, onStdout = null, onStderr = null, onChild = null } = {}
) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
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
