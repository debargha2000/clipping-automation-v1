import fs from 'node:fs';
import { getConfig } from '../config.js';
import { computeFileSha256 } from '../infra/fs-cache.js';
import { probeMedia } from './probe.js';
import {
  cleanQaErrorMessage,
  evaluateMediaQuality,
  finiteNumber,
  measureRenderedMediaQuality,
  MEDIA_QA_DOMINANT_RATIO,
  MEDIA_QA_MIN_DOMINANT_SEC,
  parseBlackSegments,
  parseLoudnessStats,
  parseSilenceSegments,
} from './render-qa-metrics.js';
import { probeSeekAlignment } from './seek-guard.js';

export {
  evaluateMediaQuality,
  measureRenderedMediaQuality,
  MEDIA_QA_DOMINANT_RATIO,
  MEDIA_QA_MIN_DOMINANT_SEC,
  parseBlackSegments,
  parseLoudnessStats,
  parseSilenceSegments,
};

export const RENDERED_OUTPUT_WIDTH = 1080;
export const RENDERED_OUTPUT_HEIGHT = 1920;
export const RENDERED_OUTPUT_TOLERANCE_SEC = 0.75;

export function evaluateRenderedOutputMetadata(meta, {
  expectedDurationSec = 0,
  requireAudio = true,
  requireRenderedDimensions = true,
  durationToleranceSec = RENDERED_OUTPUT_TOLERANCE_SEC,
} = {}) {
  const failures = [];
  const expectedDuration = Math.max(0, Number(expectedDurationSec) || 0);
  const actualDuration = Number(meta?.durationSec || 0);

  if (!Number.isFinite(actualDuration) || actualDuration <= 0) {
    failures.push(`invalid duration (${meta?.durationSec ?? 'unknown'})`);
  } else if (expectedDuration > 0 && Math.abs(actualDuration - expectedDuration) > durationToleranceSec) {
    failures.push(`duration ${actualDuration.toFixed(3)}s differs from expected ${expectedDuration.toFixed(3)}s by more than ${durationToleranceSec}s`);
  }

  if (requireRenderedDimensions) {
    const width = Number(meta?.width || 0);
    const height = Number(meta?.height || 0);
    if (width !== RENDERED_OUTPUT_WIDTH || height !== RENDERED_OUTPUT_HEIGHT) {
      failures.push(`resolution ${width || '?'}x${height || '?'} instead of ${RENDERED_OUTPUT_WIDTH}x${RENDERED_OUTPUT_HEIGHT}`);
    }
  }

  if (requireAudio && !meta?.hasAudio) failures.push('missing audio stream');
  return { ok: failures.length === 0, failures, meta };
}

export async function verifyRenderedOutputSync(outputPath, durationSec, { checkpoints = [0, 0.5] } = {}) {
  const dur = Math.max(0.1, Number(durationSec) || 0.1);
  const failures = [];
  const safeCheckpoints = checkpoints
    .map(frac => Number(frac))
    .filter(frac => Number.isFinite(frac) && frac >= 0 && frac <= 1)
    .map(frac => Math.min(Math.max(0, dur * frac - (frac === 1 ? 0.2 : 0)), Math.max(0, dur - 0.2)));
  const uniqueCheckpoints = [...new Set(safeCheckpoints.map(t => Number(t.toFixed(3))))];

  const syncResults = await Promise.all(
    (uniqueCheckpoints.length > 0 ? uniqueCheckpoints : [0]).map(async checkpoint => {
      try {
        const { videoPts, audioPts, driftSec } = await probeSeekAlignment(outputPath, checkpoint);
        if (videoPts == null || audioPts == null) {
          return `missing video/audio near ${checkpoint.toFixed(2)}s (video=${videoPts}, audio=${audioPts})`;
        }
        if (driftSec != null && driftSec > 1.0) {
          return `A/V drift ${driftSec.toFixed(3)}s near ${checkpoint.toFixed(2)}s`;
        }
        return null;
      } catch (err) {
        return `sync probe failed near ${checkpoint.toFixed(2)}s: ${cleanQaErrorMessage(err)}`;
      }
    })
  );
  for (const msg of syncResults) {
    if (msg) failures.push(msg);
  }
  return { ok: failures.length === 0, failures };
}

export async function isReusableRenderedOutput(clip, { verifyChecksum = true } = {}) {
  if (!clip || clip.render_status !== 'rendered' || !clip.render_path) {
    return { ok: false, reason: 'not rendered' };
  }
  const outputPath = clip.render_path;
  if (!fs.existsSync(outputPath)) return { ok: false, reason: 'rendered output missing' };
  try {
    if (!fs.statSync(outputPath).isFile() || fs.statSync(outputPath).size <= 0) return { ok: false, reason: 'rendered output empty' };
  } catch {
    return { ok: false, reason: 'rendered output inaccessible' };
  }

  let meta;
  try {
    meta = await probeMedia(outputPath);
  } catch (err) {
    return { ok: false, reason: `rendered output unreadable: ${cleanQaErrorMessage(err)}` };
  }
  const evaluation = evaluateRenderedOutputMetadata(meta, { expectedDurationSec: Number(clip.duration_sec || 0) });
  if (!evaluation.ok) return { ok: false, reason: evaluation.failures.join('; '), meta };

  if (verifyChecksum && clip.render_checksum) {
    try {
      const actual = await computeFileSha256(outputPath);
      if (actual !== clip.render_checksum) return { ok: false, reason: 'checksum mismatch', meta };
    } catch (err) {
      return { ok: false, reason: `checksum unavailable: ${cleanQaErrorMessage(err)}`, meta };
    }
  }

  return { ok: true, meta };
}

export async function verifyStoredChecksum(clip) {
  if (!clip?.render_checksum) return { ok: true, checked: false };
  if (!clip.render_path || !fs.existsSync(clip.render_path)) {
    return { ok: false, checked: true, reason: 'rendered output missing' };
  }
  try {
    const actual = await computeFileSha256(clip.render_path);
    if (actual !== clip.render_checksum) return { ok: false, checked: true, reason: 'checksum mismatch' };
    return { ok: true, checked: true };
  } catch (err) {
    return { ok: false, checked: true, reason: `checksum unavailable: ${cleanQaErrorMessage(err)}` };
  }
}

export async function verifyRenderedOutput(outputPath, {
  expectedDurationSec = 0,
  requireAudio = true,
  requireRenderedDimensions = true,
  checkSync = true,
  checkMediaQuality = true,
  onChild = null,
  silenceStrict = getConfig().media.renderQaSilenceStrict,
} = {}) {
  if (!outputPath || !fs.existsSync(outputPath)) throw new Error('Rendered output verification failed: output file missing');
  const stat = fs.statSync(outputPath);
  if (!stat.isFile() || stat.size <= 0) throw new Error('Rendered output verification failed: output file is empty');

  let meta;
  try {
    meta = await probeMedia(outputPath);
  } catch (err) {
    throw new Error(`Rendered output verification failed: ${cleanQaErrorMessage(err)}`);
  }

  const checks = [evaluateRenderedOutputMetadata(meta, { expectedDurationSec, requireAudio, requireRenderedDimensions })];
  const expectedDuration = Math.max(0, Number(expectedDurationSec) || 0);
  const runSync = checkSync && meta.hasAudio && Number(meta.durationSec || 0) > 0;
  const runQa = checkMediaQuality && Number(meta.durationSec || 0) > 0;
  const [syncResult, quality] = await Promise.all([
    runSync ? verifyRenderedOutputSync(outputPath, meta.durationSec) : null,
    runQa ? measureRenderedMediaQuality(outputPath, meta.durationSec, { onChild, silenceStrict }) : null,
  ]);
  if (syncResult) checks.push(syncResult);
  if (quality) checks.push(quality);

  const failures = checks.flatMap(check => check.failures || []);
  if (failures.length > 0) throw new Error(`Rendered output verification failed: ${failures.join('; ')}`);
  return { ...checks[0], failures: [], syncChecked: checkSync, quality, outputPath, expectedDurationSec: expectedDuration || null, bytes: stat.size };
}

export function buildRenderCheckReport(
  verification,
  { checksum = null, bytes = null, encoderUsed = null, fallbackWarnings = [], verifiedAt = new Date().toISOString() } = {}
) {
  const meta = verification?.meta || {};
  const quality = verification?.quality || null;
  const loudness = quality?.loudness || null;
  const warnings = [...new Set([...(quality?.warnings || []), ...(fallbackWarnings || []).filter(Boolean)])];
  return {
    verifiedAt,
    ...(encoderUsed ? { encoderUsed } : {}),
    width: Number(meta.width || 0) || null,
    height: Number(meta.height || 0) || null,
    durationSec: Number(meta.durationSec || 0) || null,
    expectedDurationSec: verification?.expectedDurationSec ?? null,
    hasAudio: Boolean(meta.hasAudio),
    syncChecked: Boolean(verification?.syncChecked),
    checksum: checksum || null,
    bytes: Number(bytes || 0) || Math.max(0, Number(verification?.bytes || 0)) || null,
    loudnessI: loudness ? finiteNumber(loudness.integratedLufs) : null,
    loudnessTp: loudness ? finiteNumber(loudness.truePeakDb) : null,
    loudnessLra: loudness ? finiteNumber(loudness.lra) : null,
    silenceSec: quality ? Number(quality.silenceSec || 0) : null,
    silenceRatio: quality ? Number(quality.silenceRatio || 0) : null,
    blackSec: quality ? Number(quality.blackSec || 0) : null,
    blackRatio: quality ? Number(quality.blackRatio || 0) : null,
    qualityWarnings: warnings,
  };
}
