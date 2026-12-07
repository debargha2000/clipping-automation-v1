import fs from 'node:fs';
import path from 'node:path';

const CLIP_FILE_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[-.](\d+)(\.tmp)?)?\.(mp4|ass|srt)$/i;

export function parseClipArtifactFilename(filename) {
  const m = CLIP_FILE_RE.exec(String(filename || ''));
  if (!m) return null;
  return {
    clipId: m[1],
    stamp: m[2] ? Number(m[2]) : null,
    isTemp: Boolean(m[3]),
    ext: m[4].toLowerCase(),
  };
}

export function safeStat(filePath) {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

export function sumDirBytes(dirPath) {
  const st = safeStat(dirPath);
  if (!st?.isDirectory()) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const p = path.join(dirPath, entry.name);
    total += entry.isDirectory() ? sumDirBytes(p) : (safeStat(p)?.size || 0);
  }
  return total;
}

export function countDirFiles(dirPath) {
  const st = safeStat(dirPath);
  if (!st?.isDirectory()) return 0;
  let n = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const p = path.join(dirPath, entry.name);
    n += entry.isDirectory() ? countDirFiles(p) : 1;
  }
  return n;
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

export function moveFileToArchiveSync(srcPath, destPath) {
  const st = safeStat(srcPath);
  if (!st || !st.isFile()) return false;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  try {
    fs.renameSync(srcPath, destPath);
    return true;
  } catch (err) {
    if (!['EXDEV', 'EPERM', 'EBUSY', 'EACCES'].includes(err?.code)) throw err;
  }
  fs.copyFileSync(srcPath, destPath);
  const copied = safeStat(destPath);
  if (!copied || copied.size !== st.size) {
    throw new Error(`Archive verification failed for ${path.basename(srcPath)} -> ${destPath}`);
  }
  fs.unlinkSync(srcPath);
  return true;
}

export function archiveRemovedClipFiles(jobId, removedClipIds, { jobsDir, reason = 'rescore' } = {}) {
  const ids = new Set((removedClipIds || []).filter(Boolean));
  if (!jobsDir || ids.size === 0) return { archived: [], archiveDir: null };

  const jobDir = path.join(jobsDir, jobId);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const archiveDir = path.join(jobDir, '.archive', `${stamp}-${reason}`);
  const archived = [];

  for (const bucket of ['clips', 'subs']) {
    const bucketDir = path.join(jobDir, bucket);
    if (!fs.existsSync(bucketDir)) continue;
    for (const name of fs.readdirSync(bucketDir)) {
      const parsed = parseClipArtifactFilename(name);
      if (!parsed || !ids.has(parsed.clipId)) continue;
      const srcPath = path.join(bucketDir, name);
      const destPath = path.join(archiveDir, bucket, name);
      if (moveFileToArchiveSync(srcPath, destPath)) {
        archived.push({ bucket, file: name, clipId: parsed.clipId, archivedPath: destPath });
      }
    }
  }
  return { archived, archiveDir: archived.length > 0 ? archiveDir : null };
}
