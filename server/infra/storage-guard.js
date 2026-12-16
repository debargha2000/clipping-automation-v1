import fs from 'node:fs';
import path from 'node:path';

const TEMP_FILE_PATTERNS = [
  /\.tmp\.mp4$/i,
  /\.tmp\.wav$/i,
  /\.partial\.json$/i,
  /^transcript_shard_\d+\.json$/i,
  /^transcript.*\.partial\.json$/i,
];

function walkFiles(rootDir) {
  const out = [];
  if (!rootDir || !fs.existsSync(rootDir)) return out;
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  return out;
}

export function getDataUsageBytes(dataDir) {
  let total = 0;
  for (const file of walkFiles(dataDir)) {
    try { total += fs.statSync(file).size; } catch {}
  }
  return total;
}

export function assertWithinDataQuota(dataDir, maxBytes) {
  const limit = Math.max(0, Number(maxBytes) || 0);
  if (limit <= 0) return { ok: true, usedBytes: null, maxBytes: 0 };
  const usedBytes = getDataUsageBytes(dataDir);
  if (usedBytes > limit) {
    throw new Error(
      `ClipSmith data directory is over its configured quota (${(usedBytes / 1e9).toFixed(2)} GB used, ${(limit / 1e9).toFixed(2)} GB limit). `
      + 'Delete old jobs or raise CLIPSMITH_MAX_DATA_BYTES.',
    );
  }
  return { ok: true, usedBytes, maxBytes: limit };
}

function dirSizeBytes(rootDir) {
  let total = 0;
  for (const file of walkFiles(rootDir)) {
    try { total += fs.statSync(file).size; } catch {}
  }
  return total;
}

export function pruneJobArchives(jobsDir, { retentionMs = 0, now = Date.now() } = {}) {
  const retention = Math.max(0, Number(retentionMs) || 0);
  const result = { removedDirs: 0, freedBytes: 0 };
  if (retention <= 0 || !jobsDir || !fs.existsSync(jobsDir)) return result;
  const cutoff = now - retention;

  for (const jobEntry of fs.readdirSync(jobsDir, { withFileTypes: true })) {
    if (!jobEntry.isDirectory()) continue;
    const archiveRoot = path.join(jobsDir, jobEntry.name, '.archive');
    if (!fs.existsSync(archiveRoot)) continue;
    for (const entry of fs.readdirSync(archiveRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dirPath = path.join(archiveRoot, entry.name);
      let stat;
      try { stat = fs.statSync(dirPath); } catch { continue; }
      if (stat.mtimeMs >= cutoff) continue;
      const bytes = dirSizeBytes(dirPath);
      try {
        fs.rmSync(dirPath, { recursive: true, force: true });
        result.removedDirs++;
        result.freedBytes += bytes;
      } catch {}
    }
  }
  return result;
}

export function pruneStaleTempFiles(jobsDir, { maxAgeMs = 0, now = Date.now(), protectedJobIds = null } = {}) {
  const maxAge = Math.max(0, Number(maxAgeMs) || 0);
  const result = { removedFiles: 0, freedBytes: 0 };
  if (maxAge <= 0 || !jobsDir || !fs.existsSync(jobsDir)) return result;
  const cutoff = now - maxAge;

  for (const file of walkFiles(jobsDir)) {
    if (protectedJobIds && protectedJobIds.size > 0) {
      const topDir = path.relative(jobsDir, file).split(path.sep)[0];
      if (topDir && protectedJobIds.has(topDir)) continue;
    }
    const base = path.basename(file);
    if (!TEMP_FILE_PATTERNS.some(re => re.test(base))) continue;
    let stat;
    try { stat = fs.statSync(file); } catch { continue; }
    if (stat.mtimeMs >= cutoff) continue;
    try {
      fs.unlinkSync(file);
      result.removedFiles++;
      result.freedBytes += stat.size;
    } catch {}
  }
  return result;
}
