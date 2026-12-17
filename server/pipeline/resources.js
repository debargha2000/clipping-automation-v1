import os from 'node:os';
import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { resolveBinaries } from '../paths.js';

let _hwCache = null;
let _hwPromise = null;
let _ffmpegGpuProbe = null;

export function getHostMemorySnapshot() {
  const cpuCount = Math.max(1, os.cpus()?.length || 4);
  const totalRamMb = Math.round(os.totalmem() / 1048576);
  const freeRamMb = Math.round(os.freemem() / 1048576);
  return { cpuCount, totalRamMb, freeRamMb };
}

export async function probeHardwareCapabilities({ force = false } = {}) {
  const ttlMs = _hwCache?.data?.gpuName ? 4_000 : 30_000;
  if (!force && _hwCache && Date.now() - _hwCache.ts < ttlMs) {
    return _hwCache.data;
  }
  if (!force && _hwPromise) return _hwPromise;

  _hwPromise = (async () => {
    const { ffmpeg } = resolveBinaries();
    let gpuName = null;
    let vramTotalMb = 0;
    let vramFreeMb = 0;
    let gpuUtilPct = 0;
    let encoderUtilPct = 0;

    try {
      const nv = await runProcess('nvidia-smi', [
        '--query-gpu=name,memory.total,memory.free,utilization.gpu,utilization.encoder',
        '--format=csv,noheader,nounits',
      ], { timeoutMs: 3000 });
      if (nv.code === 0 && nv.stdout.trim()) {
        const parts = nv.stdout.trim().split(/\r?\n/)[0].split(',').map(s => s.trim());
        gpuName = parts[0] || null;
        vramTotalMb = Number(parts[1]) || 0;
        vramFreeMb = Number(parts[2]) || 0;
        gpuUtilPct = Number(parts[3]) || 0;
        encoderUtilPct = Number(parts[4]) || 0;
      }
    } catch {
      // nvidia-smi unavailable on CPU-only or AMD-only hosts.
    }

    const hwaccels = [];
    const encoders = [];
    let hasScaleCuda = false;
    let hasNvenc = false;
    let hasAmf = false;
    let hasQsv = false;
    let hasCudaDecode = false;
    if (ffmpeg) {
      try {
        const [ha, enc, flt] = await Promise.all([
          runProcess(ffmpeg, ['-hide_banner', '-hwaccels'], { timeoutMs: 3000 }),
          runProcess(ffmpeg, ['-hide_banner', '-encoders'], { timeoutMs: 4000 }),
          runProcess(ffmpeg, ['-hide_banner', '-filters'], { timeoutMs: 4000 }),
        ]);
        if (ha.code === 0) hwaccels.push(...ha.stdout.split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(t => t && !t.startsWith('hardware')));
        if (enc.code === 0) encoders.push(...['h264_nvenc', 'h264_amf', 'h264_qsv', 'h264_mf'].filter(n => enc.stdout.includes(n)));
        if (flt.code === 0) hasScaleCuda = /\bscale_cuda\b/.test(flt.stdout);
        if (force || _ffmpegGpuProbe?.bin !== ffmpeg) {
          const probeEnc = (codec, extra = []) => (encoders.includes(codec)
            ? runProcess(ffmpeg, ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:duration=0.1', '-frames:v', '1', '-c:v', codec, ...extra, '-f', 'null', '-'], { timeoutMs: 6000 }).then(r => r.code === 0).catch(() => false)
            : Promise.resolve(false));
          const [nvenc, amf, qsv, cuda] = await Promise.all([
            probeEnc('h264_nvenc', ['-preset', 'p4']),
            probeEnc('h264_amf'),
            probeEnc('h264_qsv'),
            hwaccels.includes('cuda')
              ? runProcess(ffmpeg, ['-hide_banner', '-v', 'error', '-init_hw_device', 'cuda=cu:0', '-f', 'lavfi', '-i', 'nullsrc=s=64x64:d=0.05', '-frames:v', '1', '-f', 'null', '-'], { timeoutMs: 6000 }).then(r => r.code === 0).catch(() => false)
              : Promise.resolve(false),
          ]);
          _ffmpegGpuProbe = { bin: ffmpeg, nvenc, amf, qsv, cuda };
        }
        hasNvenc = Boolean(_ffmpegGpuProbe?.nvenc);
        hasAmf = Boolean(_ffmpegGpuProbe?.amf);
        hasQsv = Boolean(_ffmpegGpuProbe?.qsv);
        hasCudaDecode = Boolean(_ffmpegGpuProbe?.cuda);
        hasScaleCuda = hasScaleCuda && hasCudaDecode;
      } catch {
        // Non-fatal probe error.
      }
    }

    const data = {
      gpuName, vramTotalMb, vramFreeMb, gpuUtilPct, encoderUtilPct,
      hasCudaDecode, hasScaleCuda, hasNvenc, hasAmf, hasQsv, encoders, hwaccels,
    };
    _hwCache = { ts: Date.now(), data };
    return data;
  })().finally(() => {
    _hwPromise = null;
  });

  return _hwPromise;
}

export function selectNvencProfile({
  mode = 'auto',
  vramFreeMb = 0,
  encoderUtilPct = 0,
  renderWorkers = 1,
  activeRenders = 0,
  purpose = 'render',
} = {}) {
  if (purpose === 'preview') {
    return { preset: 'p2', cq: 26, tuneHq: false, lookahead: 0, tier: 'preview' };
  }
  if (mode === 'eco' || encoderUtilPct >= 85 || (vramFreeMb > 0 && vramFreeMb < 700)) {
    return { preset: 'p3', cq: 23, tuneHq: false, lookahead: 0, tier: 'fast' };
  }
  const hasHeadroom = encoderUtilPct < 55 && (vramFreeMb === 0 || vramFreeMb >= 1400);
  if (mode === 'max' || (hasHeadroom && renderWorkers <= 3 && activeRenders <= 2)) {
    return { preset: 'p4', cq: 20, tuneHq: true, lookahead: 12, tier: 'hq' };
  }
  return { preset: 'p4', cq: 21, tuneHq: encoderUtilPct < 70, lookahead: 0, tier: 'balanced' };
}

/**
 * Computes adaptive concurrency across CPU threads, live free RAM, and GPU VRAM/utilization.
 * Automatically scales up on idle multicore/GPU machines and throttles cleanly under RAM/GPU pressure.
 */
export async function computeResourcePlan({
  refreshGpu = false,
  whisperCuda = false,
  activeJobs = 1,
  activeRenders = 0,
  purpose = 'render',
} = {}) {
  const cfg = getConfig();
  const mode = cfg.media.resourceMode || 'auto';
  const host = getHostMemorySnapshot();
  const hw = await probeHardwareCapabilities({ force: refreshGpu });
  const jobShare = Math.max(1, Number(activeJobs) || 1);

  const reserveThreads = mode === 'max' ? 1 : mode === 'eco' ? Math.max(2, Math.floor(host.cpuCount / 2)) : 2;
  const cpuBudget = Math.max(2, Math.floor((host.cpuCount - reserveThreads) / jobShare));
  const ramReserveMb = mode === 'max' ? 768 : mode === 'eco' ? 2560 : 1150;
  const usableRamMb = Math.max(512, Math.floor((host.freeRamMb - ramReserveMb) / jobShare));

  const encPref = cfg.media.encoder || 'auto';
  const useNvenc = encPref !== 'cpu' && (hw.hasNvenc || encPref === 'nvenc');
  const useAmf = !useNvenc && encPref !== 'cpu' && hw.hasAmf;
  const maxRenderCap = useNvenc
    ? (mode === 'max' ? 6 : mode === 'eco' ? 1 : (hw.vramTotalMb >= 3500 ? 5 : 4))
    : useAmf
      ? (mode === 'max' ? 5 : mode === 'eco' ? 1 : 4)
      : (mode === 'max' ? 4 : mode === 'eco' ? 1 : 3);

  let renderWorkers;
  if (cfg.media.renderConcurrency > 0) {
    renderWorkers = cfg.media.renderConcurrency;
  } else if (useNvenc) {
    const vramWorkers = hw.vramFreeMb > 0 ? Math.max(1, Math.floor((hw.vramFreeMb - 350) / 420)) : 2;
    const ramWorkers = Math.max(1, Math.floor(usableRamMb / 380));
    const cpuWorkers = Math.max(1, Math.floor(cpuBudget / 2));
    const encUtilCap = hw.encoderUtilPct >= 92 ? 2 : hw.encoderUtilPct >= 82 ? 3 : maxRenderCap;
    renderWorkers = Math.max(1, Math.min(maxRenderCap, encUtilCap, vramWorkers, ramWorkers, cpuWorkers));
  } else if (useAmf) {
    const ramWorkers = Math.max(1, Math.floor(usableRamMb / 420));
    const cpuWorkers = Math.max(1, Math.floor(cpuBudget / 2));
    renderWorkers = Math.max(1, Math.min(maxRenderCap, ramWorkers, cpuWorkers));
  } else {
    const ramWorkers = Math.max(1, Math.floor(usableRamMb / 640));
    const cpuWorkers = Math.max(1, Math.floor(cpuBudget / 4));
    renderWorkers = Math.max(1, Math.min(maxRenderCap, ramWorkers, cpuWorkers));
  }

  const framingWorkers = cfg.media.framingConcurrency > 0
    ? cfg.media.framingConcurrency
    : Math.max(1, Math.min(mode === 'max' ? 10 : mode === 'eco' ? 2 : 6, Math.floor(cpuBudget / 2), Math.floor(usableRamMb / 280)));

  const cpuWhisperDefault = Math.max(1, Math.min(mode === 'max' ? 4 : 3, Math.floor(cpuBudget / 4), Math.floor(usableRamMb / 1050)));
  const lowFreeVram = Boolean(whisperCuda && hw.vramFreeMb > 0 && (hw.vramFreeMb < 1100 || (cfg.whisper.maxVramMb > 0 && hw.vramFreeMb < Math.min(1800, Math.round(cfg.whisper.maxVramMb * 0.45)))));
  const whisperForceCpu = cfg.whisper.workers <= 0 && lowFreeVram;
  const whisperWorkers = cfg.whisper.workers > 0 ? cfg.whisper.workers
    : (whisperCuda && !whisperForceCpu) ? (mode === 'max' && hw.vramFreeMb >= 2600 ? 2 : 1) : cpuWhisperDefault;

  const jobConcurrency = cfg.media.jobConcurrency > 0
    ? cfg.media.jobConcurrency
    : (mode === 'eco' ? 1 : (usableRamMb >= 1800 && cpuBudget >= 6 ? 2 : 1));

  const ffmpegThreadsPerWorker = Math.max(2, Math.floor(cpuBudget / Math.max(1, renderWorkers)));
  const nvencProfile = useNvenc
    ? selectNvencProfile({
        mode,
        vramFreeMb: hw.vramFreeMb,
        encoderUtilPct: hw.encoderUtilPct,
        renderWorkers,
        activeRenders,
        purpose,
      })
    : null;

  return {
    mode,
    ...host,
    hw,
    cpuBudget,
    usableRamMb,
    renderWorkers,
    framingWorkers,
    whisperWorkers,
    whisperForceCpu,
    jobConcurrency,
    ffmpegThreadsPerWorker,
    nvencProfile,
  };
}

export async function getSystemResourcesOverview({ whisperCuda = false } = {}) {
  const plan = await computeResourcePlan({ whisperCuda });
  return {
    mode: plan.mode,
    cpuCount: plan.cpuCount,
    cpuModel: os.cpus()?.[0]?.model?.trim() || 'CPU',
    totalRamMb: plan.totalRamMb,
    freeRamMb: plan.freeRamMb,
    gpuName: plan.hw.gpuName,
    vramTotalMb: plan.hw.vramTotalMb,
    vramFreeMb: plan.hw.vramFreeMb,
    gpuUtilPct: plan.hw.gpuUtilPct,
    encoderUtilPct: plan.hw.encoderUtilPct,
    hasNvenc: plan.hw.hasNvenc,
    hasAmf: plan.hw.hasAmf,
    hasCudaDecode: plan.hw.hasCudaDecode,
    hasScaleCuda: plan.hw.hasScaleCuda,
    nvencProfile: plan.nvencProfile,
    renderWorkers: plan.renderWorkers,
    framingWorkers: plan.framingWorkers,
    whisperWorkers: plan.whisperWorkers,
    jobConcurrency: plan.jobConcurrency,
  };
}
