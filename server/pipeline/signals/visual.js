import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../../config.js';
import { runProcess } from '../../infra/process.js';
import { resolveBinaries } from '../../paths.js';
import { resolveVideoDecodeArgs } from '../framing.js';
import { probeHardwareCapabilities } from '../resources.js';

export function parseScdetOutput(stdout) {
  const entries = [];
  let cur = null;
  for (const raw of String(stdout || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const frameMatch = /^frame:\s*\d+\s+pts:\s*\S+\s+pts_time:([0-9.+-]+)/i.exec(line);
    if (frameMatch) {
      if (cur && Number.isFinite(cur.t)) entries.push(cur);
      cur = { t: Number(frameMatch[1]), mafd: 0, sceneScore: 0 };
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('lavfi.scd.mafd=')) {
      const v = Number(line.slice('lavfi.scd.mafd='.length));
      if (Number.isFinite(v)) cur.mafd = Number(v.toFixed(3));
    } else if (line.startsWith('lavfi.scd.score=')) {
      const v = Number(line.slice('lavfi.scd.score='.length));
      if (Number.isFinite(v)) cur.sceneScore = Number(v.toFixed(3));
    }
  }
  if (cur && Number.isFinite(cur.t)) entries.push(cur);
  return entries.sort((a, b) => a.t - b.t);
}

/**
 * Low-cost FFmpeg scene-change & visual motion sampler (1 Hz).
 * For VODs > 15 min, decodes only keyframes so analysis finishes in seconds.
 */
export async function detectVisualActivity(videoPath, durationSec = 0, { onChild = null } = {}) {
  const { ffmpeg } = resolveBinaries();
  if (!ffmpeg || !videoPath) return [];

  const hw = await probeHardwareCapabilities();
  const useCudaScale = getConfig().media.encoder !== 'cpu' && hw.hasCudaDecode && hw.hasScaleCuda;
  const decodeArgs = await resolveVideoDecodeArgs({ hwaccelOutputCuda: useCudaScale });
  const buildArgs = (dArgs, cudaScale = false) => {
    const args = ['-nostdin', '-hide_banner', '-v', 'error', ...dArgs, '-threads', '0'];
    if (Number(durationSec) > 45) args.push('-skip_frame', 'nokey');
    const vf = cudaScale
      ? 'scale_cuda=160:-2:format=nv12,hwdownload,format=nv12,fps=1,scdet=threshold=8,metadata=mode=print:file=-'
      : 'fps=1,scale=160:-2,scdet=threshold=8,metadata=mode=print:file=-';
    args.push('-i', path.resolve(videoPath), '-an', '-vf', vf, '-f', 'null', '-');
    return args;
  };

  const idleTimeoutMs = getConfig().media.ffmpegIdleTimeoutMs;
  try {
    let res = await runProcess(ffmpeg, buildArgs(decodeArgs, useCudaScale), { onChild, idleTimeoutMs });
    if (decodeArgs.length > 0 && res.code !== 0 && !res.stdout) {
      res = await runProcess(ffmpeg, buildArgs([], false), { onChild, idleTimeoutMs });
    }
    if (res.code !== 0 && !res.stdout) return [];
    return parseScdetOutput(res.stdout);
  } catch {
    return [];
  }
}

/**
 * Targeted frame-accurate (1 fps, no keyframe skipping) visual burst sampler for top hotspot windows
 * on long-GOP streams where keyframe-only scans skip intra-GOP visual spikes.
 */
export async function sampleVisualActivityWindows(videoPath, peakTimes = [], { windowSec = 10, maxWindows = 8, onChild = null } = {}) {
  const { ffmpeg } = resolveBinaries();
  if (!ffmpeg || !videoPath || !Array.isArray(peakTimes) || peakTimes.length === 0) return [];
  const windows = [];
  for (const rawT of peakTimes) {
    const t = Number(rawT);
    if (!Number.isFinite(t) || t < 0) continue;
    const s = Math.max(0, t - windowSec * 0.5);
    if (windows.some(w => Math.abs(w.start - s) < windowSec * 0.7)) continue;
    windows.push({ start: Number(s.toFixed(2)), dur: windowSec });
    if (windows.length >= maxWindows) break;
  }
  const idleTimeoutMs = getConfig().media.ffmpegIdleTimeoutMs;
  const hw = await probeHardwareCapabilities();
  const useCudaScale = getConfig().media.encoder !== 'cpu' && hw.hasCudaDecode && hw.hasScaleCuda;
  const decodeArgs = await resolveVideoDecodeArgs({ hwaccelOutputCuda: useCudaScale });
  const all = [];
  for (let i = 0; i < windows.length; i += 2) {
    const batch = windows.slice(i, i + 2);
    const settled = await Promise.all(batch.map(async w => {
      const vfCuda = 'scale_cuda=160:-2:format=nv12,hwdownload,format=nv12,fps=1,scdet=threshold=8,metadata=mode=print:file=-';
      const vfCpu = 'fps=1,scale=160:-2,scdet=threshold=8,metadata=mode=print:file=-';
      const mkArgs = (dArgs, vf) => [
        '-nostdin', '-hide_banner', '-v', 'error', ...dArgs, '-threads', '0',
        '-ss', String(w.start), '-t', String(w.dur), '-i', path.resolve(videoPath), '-an',
        '-vf', vf, '-f', 'null', '-',
      ];
      let res = await runProcess(ffmpeg, mkArgs(decodeArgs, useCudaScale ? vfCuda : vfCpu), { onChild, idleTimeoutMs }).catch(() => ({ code: 1, stdout: '' }));
      if (decodeArgs.length > 0 && res?.code !== 0 && !res?.stdout) {
        res = await runProcess(ffmpeg, mkArgs([], vfCpu), { onChild, idleTimeoutMs }).catch(() => ({ code: 1, stdout: '' }));
      }
      if (!res?.stdout) return [];
      return parseScdetOutput(res.stdout).map(e => ({ ...e, t: Number((e.t + w.start).toFixed(2)) }));
    }));
    for (const items of settled) all.push(...items);
  }
  return all.sort((a, b) => a.t - b.t);
}

/**
 * Generates an optional 3x2 contact-sheet JPG of keyframe thumbnails using fast input seeks + hardware decode.
 */
export async function generateKeyframeGrid(videoPath, timestamps, outJpgPath, { onChild = null } = {}) {
  const { ffmpeg } = resolveBinaries();
  if (!ffmpeg || !videoPath || !fs.existsSync(videoPath) || !timestamps?.length) return null;
  const picks = timestamps.slice(0, 6).map(t => Math.max(0, Number(t) || 0));
  while (picks.length < 6) picks.push(picks.at(-1) ?? 0);
  fs.mkdirSync(path.dirname(outJpgPath), { recursive: true });
  const decodeArgs = await resolveVideoDecodeArgs();
  const buildSeekGridArgs = dArgs => {
    const args = ['-nostdin', '-hide_banner', '-v', 'error', '-y'];
    for (const t of picks) args.push(...dArgs, '-ss', t.toFixed(2), '-i', path.resolve(videoPath));
    const fc = `${picks.map((_, i) => `[${i}:v]scale=320:-2,setsar=1[v${i}]`).join(';')};${picks.map((_, i) => `[v${i}]`).join('')}xstack=inputs=6:layout=0_0|w0_0|w0+w1_0|0_h0|w0_h0|w0+w1_h0[out]`;
    args.push('-filter_complex', fc, '-map', '[out]', '-frames:v', '1', path.resolve(outJpgPath));
    return args;
  };
  const idleTimeoutMs = getConfig().media.ffmpegIdleTimeoutMs;
  try {
    let res = await runProcess(ffmpeg, buildSeekGridArgs(decodeArgs), { onChild, idleTimeoutMs });
    if (res.code !== 0 && decodeArgs.length > 0) {
      res = await runProcess(ffmpeg, buildSeekGridArgs([]), { onChild, idleTimeoutMs });
    }
    return res.code === 0 && fs.existsSync(outJpgPath) ? outJpgPath : null;
  } catch {
    return null;
  }
}
