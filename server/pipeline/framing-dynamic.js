import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe, runProcess } from '../infra/process.js';
import { PROJECT_ROOT, resolveBinaries } from '../paths.js';
import { framingCacheKey } from './framing-cache.js';

/**
 * Analyzes horizontal speaker/subject salience across a clip window so 9:16 portrait crops
 * follow active speakers instead of blindly cropping the geometric center. Caches per job.
 */
export async function analyzeDynamicCrop({ sourcePath, startSec, durationSec, videoWidth, videoHeight, jobDir = null, clipId = null, onChild = null }) {
  const w = Number(videoWidth) || 0;
  const h = Number(videoHeight) || 0;
  if (w > 0 && h > 0 && w <= h) {
    return { keyframes: [{ t: 0, x: 0.5 }], medianX: 0.5 };
  }
  const cKey = framingCacheKey({ clipId, startSec, durationSec, videoWidth: w, videoHeight: h, reframeMode: 'dynamic_crop' });
  const cachePath = jobDir ? path.join(jobDir, 'framing_cache.json') : null;
  if (cachePath) {
    const cached = readJsonSafe(cachePath, {})?.[cKey];
    if (cached && Array.isArray(cached.keyframes) && Math.abs(Number(cached.startSec) - Number(startSec)) < 0.05 && Math.abs(Number(cached.durationSec) - Number(durationSec)) < 0.05) {
      return cached.plan;
    }
  }
  const { python } = resolveBinaries();
  if (!python) {
    return { keyframes: [{ t: 0, x: 0.5 }], medianX: 0.5 };
  }
  const scriptPath = path.join(PROJECT_ROOT, 'scripts', 'analyze_framing.py');
  try {
    const res = await runProcess(
      python,
      [scriptPath, path.resolve(sourcePath), String(startSec), String(durationSec)],
      { onChild, timeoutMs: 25000 }
    );
    if (res.code !== 0 || !res.stdout.trim()) {
      return { keyframes: [{ t: 0, x: 0.5 }], medianX: 0.5 };
    }
    const parsed = JSON.parse(res.stdout.trim());
    if (Array.isArray(parsed?.keyframes) && parsed.keyframes.length > 0) {
      if (cachePath) {
        const prev = readJsonSafe(cachePath, {});
        prev[cKey] = { startSec: Number(startSec), durationSec: Number(durationSec), plan: parsed };
        try { fs.mkdirSync(path.dirname(cachePath), { recursive: true }); fs.writeFileSync(cachePath, JSON.stringify(prev)); } catch {}
      }
      return parsed;
    }
  } catch {
    // Non-fatal fallback to centered crop.
  }
  return { keyframes: [{ t: 0, x: 0.5 }], medianX: 0.5 };
}