import fs from 'node:fs';
import path from 'node:path';

export function isTransientFsLock(err) {
  return err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES';
}

const waitMs = ms => new Promise(r => setTimeout(r, ms));

export function removeFileSafeSync(filePath) {
  if (!filePath) return false;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      return true;
    }
  } catch {}
  return false;
}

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

export function renameWithRetrySync(src, dest, attempts = 8) {
  for (let i = 0; i < attempts; i++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      if (isTransientFsLock(err) && i < attempts - 1) {
        const until = Date.now() + 120 * (i + 1);
        while (Date.now() < until) {}
        continue;
      }
      throw err;
    }
  }
}

export function writeFileAtomicSync(destPath, content, { encoding = 'utf8', attempts = 8 } = {}) {
  const tmpPath = `${destPath}.tmp`;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(tmpPath, content, encoding);
  renameWithRetrySync(tmpPath, destPath, attempts);
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function isPathInside(candidate, ...allowedRoots) {
  if (!candidate) return false;
  const resolved = path.resolve(candidate);
  return allowedRoots.filter(Boolean).some(root => {
    const absRoot = path.resolve(root);
    return resolved === absRoot || resolved.startsWith(absRoot + path.sep);
  });
}

export function getDiskFreeBytes(targetDir) {
  try {
    const stat = fs.statfsSync?.(targetDir);
    if (stat && Number.isFinite(Number(stat.bavail)) && Number.isFinite(Number(stat.bsize))) {
      return Number(stat.bavail) * Number(stat.bsize);
    }
  } catch {}
  return null;
}

/**
 * Non-blocking Windows-safe promotion of a rendered .tmp media file to its final path.
 * Retries transient locks on both source and destination, falls back to copy+deferred unlink,
 * and promotes to a unique versioned destination filename if the target path remains held open.
 */
function assertCopySizeMatches(srcPath, destPath, expectedBytes = null) {
  const srcStat = fs.statSync(srcPath);
  const destStat = fs.statSync(destPath);
  const expected = Number.isFinite(expectedBytes) ? expectedBytes : srcStat.size;
  if (destStat.size !== expected) {
    const err = new Error(`Promoted copy size mismatch: expected ${expected} bytes, got ${destStat.size} bytes`);
    err.code = 'ERR_COPY_SIZE_MISMATCH';
    throw err;
  }
  return destStat;
}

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
      const expectedBytes = fs.statSync(src).size;
      await fs.promises.copyFile(src, dest);
      assertCopySizeMatches(src, dest, expectedBytes);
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
  const altDest = path.join(path.dirname(dest), `${path.basename(dest, ext)}-${Date.now()}${ext}`);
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
          const expectedBytes = fs.statSync(src).size;
          await fs.promises.copyFile(src, altDest);
          assertCopySizeMatches(src, altDest, expectedBytes);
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
  const wrapped = new Error(`Failed to promote ${src} -> ${dest} after ${attemptsUsed} attempt(s) [${codeList}]: ${lastErr?.message || lastErr}`);
  wrapped.code = lastErr?.code;
  wrapped.promotionContext = { src, dest, attemptsUsed, lockCodes: [...lockCodes] };
  throw wrapped;
}
