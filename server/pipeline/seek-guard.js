import { runProcess } from '../infra/process.js';
import { resolveBinaries } from '../paths.js';

export function parseShowinfoPts(output) {
  const text = String(output || '');
  const vMatch = text.match(/\[Parsed_showinfo_[^\]]+\][^\r\n]*pts_time:([0-9.+-]+)/);
  const aMatch = text.match(/\[Parsed_ashowinfo_[^\]]+\][^\r\n]*pts_time:([0-9.+-]+)/);
  const videoPts = vMatch ? Number(vMatch[1]) : null;
  const audioPts = aMatch ? Number(aMatch[1]) : null;
  return {
    videoPts: Number.isFinite(videoPts) ? videoPts : null,
    audioPts: Number.isFinite(audioPts) ? audioPts : null,
  };
}

/**
 * Probes the first decoded video & audio PTS after seeking to `targetSec`.
 * Preserves input timestamps via `-copyts` so container gaps or A/V skew are exposed immediately.
 */
export async function probeSeekAlignment(sourcePath, targetSec, { onChild = null } = {}) {
  const { ffmpeg } = resolveBinaries();
  if (!ffmpeg) throw new Error('ffmpeg binary not found');

  const safeTarget = Math.max(0, Number(targetSec) || 0);
  const res = await runProcess(ffmpeg, [
    '-v', 'info',
    '-copyts',
    '-ss', safeTarget.toFixed(3),
    '-i', sourcePath,
    '-t', '1.0',
    '-map', '0:v:0',
    '-map', '0:a:0',
    '-vf', 'showinfo',
    '-af', 'ashowinfo',
    '-f', 'null', '-',
  ], { onChild });

  const combined = `${res.stdout}\n${res.stderr}`;
  const { videoPts, audioPts } = parseShowinfoPts(combined);
  const driftSec = (videoPts != null && audioPts != null) ? Math.abs(videoPts - audioPts) : null;
  return { videoPts, audioPts, driftSec };
}

/**
 * Samples checkpoints across a media file to catch dropped fragments or mid-file A/V timestamp holes
 * immediately after ingest rather than rendering broken clips later.
 */
export async function verifyMediaContinuity(sourcePath, durationSec, { baseStartTime = 0, onChild = null, onProgress = null } = {}) {
  const dur = Number(durationSec) || 0;
  if (dur < 8) return;

  const fractions = dur >= 25 ? [0.2, 0.4, 0.65, 0.85] : [0.5];
  for (let idx = 0; idx < fractions.length; idx++) {
    const frac = fractions[idx];
    const checkpoint = Number((dur * frac).toFixed(2));
    const { videoPts, audioPts, driftSec } = await probeSeekAlignment(sourcePath, checkpoint, { onChild });
    onProgress?.(idx + 1, fractions.length, checkpoint);
    if (videoPts == null || audioPts == null) {
      throw new Error(
        `Source media is corrupted or missing a stream near ${checkpoint.toFixed(1)}s (video=${videoPts}, audio=${audioPts}). Retry from ingest to re-download a complete source.`
      );
    }
    const videoErr = Math.abs((videoPts - baseStartTime) - checkpoint);
    if ((driftSec != null && driftSec > 3.0) || videoErr > 15.0) {
      throw new Error(
        `Source media has a timestamp gap or A/V desync near ${checkpoint.toFixed(1)}s (video=${videoPts.toFixed(1)}s, audio=${audioPts.toFixed(1)}s). Retry from ingest to re-download cleanly.`
      );
    }
  }
}

/**
 * Validates that seeking to `[startSec, startSec + durationSec]` lands on synchronized video & audio
 * before committing to a full FFmpeg clip encode.
 */
export async function assertClipSeekSync(sourcePath, startSec, durationSec, { baseStartTime = 0, sourceDuration = null, onChild = null } = {}) {
  const dur = Math.max(1, Number(durationSec) || 1);
  const srcDur = Number(sourceDuration);
  const maxProbeT = Number.isFinite(srcDur) && srcDur > 3 ? srcDur - 1.2 : Infinity;
  const rawChecks = dur >= 12 ? [startSec, startSec + Math.min(8, dur * 0.5)] : [startSec];
  const checks = [...new Set(rawChecks.map(t => Number(Math.min(maxProbeT, Math.max(0, Number(t) || 0)).toFixed(3))))];

  for (const safeT of checks) {
    const { videoPts, audioPts, driftSec } = await probeSeekAlignment(sourcePath, safeT, { onChild });
    if (videoPts == null || audioPts == null) {
      throw new Error(
        `Source video/audio frames unavailable near ${safeT.toFixed(1)}s (video=${videoPts}, audio=${audioPts}).`
      );
    }
    const seekErr = Math.abs((videoPts - baseStartTime) - safeT);
    if ((driftSec != null && driftSec > 2.0) || seekErr > 12.0) {
      throw new Error(
        `Source A/V desync detected near ${safeT.toFixed(1)}s (video=${videoPts.toFixed(1)}s vs audio=${audioPts.toFixed(1)}s). Re-run ingest to re-download a clean source.`
      );
    }
  }
}
