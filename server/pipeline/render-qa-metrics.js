import path from 'node:path';
import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { resolveBinaries } from '../paths.js';
import { resolveVideoDecodeArgs } from './framing.js';
import { probeHardwareCapabilities } from './resources.js';

const MEDIA_QA_TIMEOUT_MS = 120_000;
export const MEDIA_QA_DOMINANT_RATIO = 0.6;
export const MEDIA_QA_MIN_DOMINANT_SEC = 3;

export function finiteNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function cleanQaErrorMessage(err) {
  return String(err?.message || err || 'unknown rendered output verification failure').replace(/\s+/g, ' ').trim();
}

export function parseLoudnessStats(text) {
  const blocks = [...String(text || '').matchAll(/\{[\s\S]*?"input_i"[\s\S]*?\}/g)];
  if (blocks.length === 0) return null;
  try {
    const parsed = JSON.parse(blocks[blocks.length - 1][0]);
    return {
      integratedLufs: finiteNumber(parsed.input_i),
      truePeakDb: finiteNumber(parsed.input_tp),
      lra: finiteNumber(parsed.input_lra),
      threshold: finiteNumber(parsed.input_thresh),
      targetOffset: finiteNumber(parsed.target_offset),
    };
  } catch {
    return null;
  }
}

function parseFilterSegments(text, startLabel, endLabel, durationLabel) {
  const segments = [];
  const re = new RegExp(`${startLabel}:\\s*([0-9.]+)[\\s\\S]*?${endLabel}:\\s*([0-9.]+)[\\s\\S]*?${durationLabel}:\\s*([0-9.]+)`, 'g');
  for (const m of String(text || '').matchAll(re)) {
    const start = finiteNumber(m[1]);
    const end = finiteNumber(m[2]);
    const duration = finiteNumber(m[3]);
    if (start != null && end != null && duration != null) segments.push({ start, end, duration });
  }
  return segments;
}

export function parseSilenceSegments(text) {
  return parseFilterSegments(text, 'silence_start', 'silence_end', 'silence_duration');
}

export function parseBlackSegments(text) {
  return parseFilterSegments(text, 'black_start', 'black_end', 'black_duration');
}

function sumSegmentDurations(segments) {
  return (segments || []).reduce((sum, s) => sum + Math.max(0, Number(s.duration || 0)), 0);
}

export function evaluateMediaQuality({ durationSec = 0, loudness = null, silenceSec = 0, blackSec = 0, silenceStrict = true } = {}) {
  const dur = Math.max(0, Number(durationSec) || 0);
  const silence = Math.max(0, Number(silenceSec) || 0);
  const black = Math.max(0, Number(blackSec) || 0);
  const silenceRatio = dur > 0 ? silence / dur : 0;
  const blackRatio = dur > 0 ? black / dur : 0;
  const failures = [];
  const warnings = [];

  if (silence > MEDIA_QA_MIN_DOMINANT_SEC && silenceRatio > MEDIA_QA_DOMINANT_RATIO) {
    const message = `mostly silent (${silence.toFixed(2)}s of ${dur.toFixed(2)}s)`;
    if (silenceStrict) failures.push(message);
    else warnings.push(message);
  }
  if (black > MEDIA_QA_MIN_DOMINANT_SEC && blackRatio > MEDIA_QA_DOMINANT_RATIO) {
    // Dark scenes and letterboxed content can legitimately be mostly black;
    // surface this as persisted QA evidence instead of rejecting the render.
    warnings.push(`mostly black frames (${black.toFixed(2)}s of ${dur.toFixed(2)}s)`);
  }

  const integrated = loudness ? finiteNumber(loudness.integratedLufs) : null;
  const truePeak = loudness ? finiteNumber(loudness.truePeakDb) : null;
  if (integrated != null) {
    if (integrated < -50) failures.push(`essentially silent (integrated loudness ${integrated.toFixed(1)} LUFS)`);
    else if (Math.abs(integrated - (-16)) > 6) warnings.push(`integrated loudness ${integrated.toFixed(1)} LUFS differs from -16 LUFS target by more than 6 LU`);
  }
  if (truePeak != null && truePeak > -1.0) {
    warnings.push(`true peak ${truePeak.toFixed(1)} dBTP is close to clipping`);
  }

  return {
    ok: failures.length === 0,
    failures,
    warnings,
    silenceSec: Number(silence.toFixed(2)),
    silenceRatio: Number(silenceRatio.toFixed(3)),
    blackSec: Number(black.toFixed(2)),
    blackRatio: Number(blackRatio.toFixed(3)),
    loudness,
  };
}

export async function measureRenderedMediaQuality(outputPath, durationSec, { onChild = null, silenceStrict = true } = {}) {
  const { ffmpeg } = resolveBinaries();
  const dur = Math.max(0.1, Number(durationSec) || 0.1);
  const warnings = [];
  let loudness = null;
  let silenceSec = 0;
  let blackSec = 0;

  if (!ffmpeg) {
    warnings.push('media quality probe skipped: ffmpeg not found');
    return { ...evaluateMediaQuality({ durationSec: dur, loudness, silenceSec, blackSec, silenceStrict }), warnings };
  }

  const hw = await probeHardwareCapabilities();
  const useCudaQa = getConfig().media.encoder !== 'cpu' && hw.hasCudaDecode && hw.hasScaleCuda;
  const qaDecode = await resolveVideoDecodeArgs({ hwaccelOutputCuda: useCudaQa });
  const runBlackProbe = (dArgs, cudaScale) => runProcess(ffmpeg, [
    '-nostdin', '-hide_banner', ...dArgs, '-i', path.resolve(outputPath), '-an',
    '-vf', cudaScale
      ? 'scale_cuda=320:-2:format=nv12,hwdownload,format=nv12,blackdetect=d=2:pic_th=0.98:pix_th=0.10'
      : 'scale=320:-2,blackdetect=d=2:pic_th=0.98:pix_th=0.10',
    '-f', 'null', '-',
  ], { onChild, timeoutMs: MEDIA_QA_TIMEOUT_MS });

  const [audioRes, videoRes] = await Promise.all([
    runProcess(ffmpeg, [
      '-nostdin', '-hide_banner', '-i', path.resolve(outputPath), '-vn',
      '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json,silencedetect=noise=-50dB:d=2',
      '-f', 'null', '-',
    ], { onChild, timeoutMs: MEDIA_QA_TIMEOUT_MS }).catch(err => ({ _err: err })),
    (async () => {
      let r = await runBlackProbe(qaDecode, useCudaQa);
      if (qaDecode.length > 0 && r.code !== 0) r = await runBlackProbe([], false);
      return r;
    })().catch(err => ({ _err: err })),
  ]);

  if (audioRes?._err) {
    warnings.push(`audio media quality probe failed: ${cleanQaErrorMessage(audioRes._err)}`);
  } else {
    const combined = `${audioRes.stdout || ''}\n${audioRes.stderr || ''}`;
    loudness = parseLoudnessStats(combined);
    silenceSec = sumSegmentDurations(parseSilenceSegments(combined));
    if (!loudness) warnings.push('loudness measurement unavailable');
  }

  if (videoRes?._err) {
    warnings.push(`video media quality probe failed: ${cleanQaErrorMessage(videoRes._err)}`);
  } else {
    const combined = `${videoRes.stdout || ''}\n${videoRes.stderr || ''}`;
    blackSec = sumSegmentDurations(parseBlackSegments(combined));
  }

  const evaluated = evaluateMediaQuality({ durationSec: dur, loudness, silenceSec, blackSec, silenceStrict });
  return { ...evaluated, warnings: [...warnings, ...evaluated.warnings] };
}
