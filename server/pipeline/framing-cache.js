import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe } from '../infra/process.js';

/**
 * Framing cache utilities
 */
export function framingCacheKey({ clipId = null, startSec, durationSec, videoWidth, videoHeight, reframeMode = 'dynamic_crop' }) {
  return clipId ? String(clipId) : `${reframeMode}_${Number(startSec).toFixed(2)}_${Number(durationSec).toFixed(2)}_${videoWidth}x${videoHeight}`;
}

export function invalidateFramingCacheEntry(jobDir, clipId) {
  if (!jobDir || !clipId) return false;
  const cachePath = path.join(jobDir, 'framing_cache.json');
  const cache = readJsonSafe(cachePath, null);
  if (!cache || typeof cache !== 'object' || !(clipId in cache)) return false;
  delete cache[clipId];
  try { fs.writeFileSync(cachePath, JSON.stringify(cache)); return true; } catch { return false; }
}

// Re-export from infra/process for convenience
export { readJsonSafe } from '../infra/process.js';