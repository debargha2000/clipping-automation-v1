import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getConfig } from '../config.js';
import { readJsonSafe, runProcess } from '../infra/process.js';
import { PROJECT_ROOT, resolveBinaries } from '../paths.js';
import { framingCacheKey } from './framing-cache.js';

/**
 * Analyzes framing with speaker awareness using diarized segments and YuNet/PyAV face tracking.
 */
export async function analyzeSpeakerAwareCrop({
  sourcePath,
  startSec,
  durationSec,
  videoWidth,
  videoHeight,
  jobDir = null,
  clipId = null,
  onChild = null,
  diarizedSegments = [],
}) {
  const w = Number(videoWidth) || 0;
  const h = Number(videoHeight) || 0;
  if (w > 0 && h > 0 && w <= h) {
    return { keyframes: [{ t: 0, x: 0.5 }], medianX: 0.5, dualSpeaker: false };
  }

  const cfg = getConfig().media.speakerAwareCrop;
  if (!cfg.enabled) {
    return { keyframes: [{ t: 0, x: 0.5 }], medianX: 0.5, dualSpeaker: false };
  }

  const cKey = framingCacheKey({ clipId, startSec, durationSec, videoWidth: w, videoHeight: h, reframeMode: 'speaker_aware' });
  const cachePath = jobDir ? path.join(jobDir, 'framing_cache.json') : null;
  if (cachePath) {
    const cached = readJsonSafe(cachePath, {})?.[cKey];
    if (cached && Array.isArray(cached.keyframes) && Math.abs(Number(cached.startSec) - Number(startSec)) < 0.05 && Math.abs(Number(cached.durationSec) - Number(durationSec)) < 0.05) {
      return cached.plan;
    }
  }

  const { python } = resolveBinaries();
  if (!python) {
    return { keyframes: [{ t: 0, x: 0.5 }], medianX: 0.5, dualSpeaker: false };
  }

  const normalized = (diarizedSegments || []).map(s => ({
    start: Number(s.start ?? s.start_sec ?? 0),
    end: Number(s.end ?? s.end_sec ?? 0),
    speaker: s.speaker || 'SPEAKER_00',
  }));
  const tmpDir = jobDir || os.tmpdir();
  fs.mkdirSync(tmpDir, { recursive: true });
  const segmentsPath = path.join(tmpDir, `diarized_${clipId || 'crop'}_${Date.now()}.json`);
  const scriptPath = path.join(PROJECT_ROOT, 'scripts', 'analyze_speaker_framing.py');

  try {
    fs.writeFileSync(segmentsPath, JSON.stringify(normalized), 'utf8');
    const res = await runProcess(
      python,
      [scriptPath, path.resolve(sourcePath), String(startSec), String(durationSec), segmentsPath],
      {
        onChild,
        timeoutMs: 60_000,
        env: {
          CLIPSMITH_CROP_SMOOTHING: String(cfg.cropSmoothingSec),
          CLIPSMITH_MIN_SPEAKER_DUR: String(cfg.minSpeakerDurationSec),
          ...(cfg.talknetModel ? { CLIPSMITH_TALKNET_MODEL: cfg.talknetModel } : {}),
        },
      },
    );
    if (res.code === 0 && res.stdout.trim()) {
      const parsed = JSON.parse(res.stdout.trim());
      if (Array.isArray(parsed?.keyframes) && parsed.keyframes.length > 0) {
        if (cachePath) {
          const prev = readJsonSafe(cachePath, {});
          prev[cKey] = { startSec: Number(startSec), durationSec: Number(durationSec), plan: parsed };
          try { fs.writeFileSync(cachePath, JSON.stringify(prev)); } catch {}
        }
        return parsed;
      }
    }
  } catch {
    // Non-fatal fallback to centered crop.
  } finally {
    try { fs.unlinkSync(segmentsPath); } catch {}
  }
  return { keyframes: [{ t: 0, x: 0.5 }], medianX: 0.5, dualSpeaker: false };
}
