import fs from 'node:fs';
import path from 'node:path';

export const WATCH_VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4a', '.avi', '.ts', '.mts', '.m2ts']);

export function scanWatchEntries(dir, { extensions = WATCH_VIDEO_EXTENSIONS } = {}) {
  const resolvedDir = path.resolve(dir);
  if (!fs.existsSync(resolvedDir)) return [];
  const entries = [];
  for (const entry of fs.readdirSync(resolvedDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (entry.name.startsWith('.')) continue;
    if (!extensions.has(path.extname(entry.name).toLowerCase())) continue;
    const fullPath = path.join(resolvedDir, entry.name);
    try {
      const stat = fs.statSync(fullPath);
      entries.push({
        name: entry.name,
        path: fullPath,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    } catch {}
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  return entries;
}

export function createWatchState() {
  return new Map();
}

/**
 * Track file snapshots across scans. A file is ready when its size/mtime stayed
 * identical for `requiredScans` consecutive scans and it is at least `minAgeMs` old,
 * which avoids submitting files that are still being copied.
 */
export function collectReadyFiles(state, entries, { now = Date.now(), minAgeMs = 2_000, requiredScans = 2 } = {}) {
  const nextState = new Map();
  const ready = [];
  for (const entry of entries) {
    const prev = state.get(entry.path);
    const same = Boolean(prev && prev.size === entry.size && prev.mtimeMs === entry.mtimeMs);
    const snapshot = {
      ...entry,
      scans: same ? prev.scans + 1 : 1,
      firstSeenAt: same ? prev.firstSeenAt : now,
    };
    nextState.set(entry.path, snapshot);
    if (snapshot.scans >= requiredScans && now - entry.mtimeMs >= minAgeMs) ready.push(entry);
  }
  return { ready, state: nextState };
}
