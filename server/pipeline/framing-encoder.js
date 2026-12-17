import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { resolveBinaries } from '../paths.js';
import { probeHardwareCapabilities, selectNvencProfile } from './resources.js';

let _hwEncoderCache = null;
let _hwEncoderPromise = null;

export async function resolveVideoDecodeArgs({ hwaccelOutputCuda = false } = {}) {
  const pref = getConfig().media.encoder;
  if (pref === 'cpu') return [];
  const hw = await probeHardwareCapabilities();
  if (hw.hasCudaDecode && hw.hasNvenc) {
    return hwaccelOutputCuda ? ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda'] : ['-hwaccel', 'cuda'];
  }
  return [];
}

export function resolveCpuFallbackArgs(renderThreads = 0) {
  const threadFlags = renderThreads > 0 ? ['-threads', String(renderThreads)] : [];
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', ...threadFlags];
}

async function probeNvencSupport(ffmpeg) {
  const probeHq = await runProcess(ffmpeg, [
    '-hide_banner', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=256x256:duration=0.2',
    '-frames:v', '1',
    '-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'hq', '-rc-lookahead', '12', '-spatial-aq', '1', '-temporal-aq', '1', '-f', 'null', '-',
  ], { timeoutMs: 8000 }).catch(() => null);
  if (probeHq?.code === 0) return { mode: 'nvenc', aq: true, hq: true, lookahead: true };

  const probeAq = await runProcess(ffmpeg, [
    '-hide_banner', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=256x256:duration=0.2',
    '-frames:v', '1',
    '-c:v', 'h264_nvenc', '-preset', 'p4', '-spatial-aq', '1', '-temporal-aq', '1', '-f', 'null', '-',
  ], { timeoutMs: 8000 }).catch(() => null);
  if (probeAq?.code === 0) return { mode: 'nvenc', aq: true, hq: false, lookahead: false };

  const probeBasic = await runProcess(ffmpeg, [
    '-hide_banner', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=256x256:duration=0.2',
    '-frames:v', '1',
    '-c:v', 'h264_nvenc', '-preset', 'p4', '-f', 'null', '-',
  ], { timeoutMs: 8000 }).catch(() => null);
  if (probeBasic?.code === 0) return { mode: 'nvenc', aq: false, hq: false, lookahead: false };
  return null;
}

export async function resolveVideoEncoderArgs({
  renderThreads = 0,
  resourcePlan = null,
  purpose = 'render',
  hwOutputCuda = false,
} = {}) {
  const cfg = getConfig().media;
  const pref = cfg.encoder;
  const threadFlags = renderThreads > 0 ? ['-threads', String(renderThreads)] : [];
  const cpuArgs = resolveCpuFallbackArgs(renderThreads);
  if (pref === 'cpu') return cpuArgs;

  if (_hwEncoderCache == null) {
    if (!_hwEncoderPromise) {
      _hwEncoderPromise = (async () => {
        const { ffmpeg } = resolveBinaries();
        if (!ffmpeg) return { mode: 'cpu', aq: false, hq: false, lookahead: false };
        const hw = await probeHardwareCapabilities();
        if (hw.hasNvenc || pref === 'nvenc') {
          const nv = await probeNvencSupport(ffmpeg);
          if (nv) return nv;
        }
        if (hw.hasAmf) return { mode: 'amf', aq: false, hq: false, lookahead: false };
        if (hw.hasQsv) return { mode: 'qsv', aq: false, hq: false, lookahead: false };
        return { mode: 'cpu', aq: false, hq: false, lookahead: false };
      })().then(info => {
        _hwEncoderCache = info;
        _hwEncoderPromise = null;
        return info;
      });
    }
    await _hwEncoderPromise;
  }

  if (_hwEncoderCache?.mode === 'nvenc' || pref === 'nvenc') {
    const profile = (purpose === 'render' && resourcePlan?.nvencProfile)
      ? resourcePlan.nvencProfile
      : selectNvencProfile({
          mode: cfg.resourceMode,
          vramFreeMb: resourcePlan?.hw?.vramFreeMb || 0,
          encoderUtilPct: resourcePlan?.hw?.encoderUtilPct || 0,
          renderWorkers: resourcePlan?.renderWorkers || 1,
          purpose,
        });
    const args = ['-c:v', 'h264_nvenc', '-preset', profile.preset];
    if (_hwEncoderCache?.hq && profile.tuneHq) args.push('-tune', 'hq');
    args.push('-rc', 'vbr', '-cq', String(profile.cq));
    if (_hwEncoderCache?.aq) args.push('-spatial-aq', '1', '-temporal-aq', '1');
    if (_hwEncoderCache?.lookahead && profile.lookahead > 0) args.push('-rc-lookahead', String(profile.lookahead));
    args.push('-b:v', '0', ...(hwOutputCuda ? [] : ['-pix_fmt', 'yuv420p']), ...threadFlags);
    return args;
  }
  if (_hwEncoderCache?.mode === 'amf') {
    const qp = purpose === 'preview' ? '26' : '22';
    return ['-c:v', 'h264_amf', '-quality', purpose === 'preview' ? 'speed' : 'balanced', '-rc', 'cqp', '-qp_i', qp, '-qp_p', qp, '-pix_fmt', 'yuv420p', ...threadFlags];
  }
  if (_hwEncoderCache?.mode === 'qsv') {
    return ['-c:v', 'h264_qsv', '-preset', purpose === 'preview' ? 'veryfast' : 'faster', '-global_quality', purpose === 'preview' ? '26' : '22', '-pix_fmt', 'yuv420p', ...threadFlags];
  }
  return cpuArgs;
}