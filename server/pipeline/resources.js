import os from 'node:os';
import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { resolveBinaries } from '../paths.js';

let _hwCache = null;
let _hwPromise = null;

export function getHostMemorySnapshot() {
  const cpuCount = Math.max(1, os.cpus()?.length || 4);
  const totalRamMb = Math.round(os.totalmem() / 1048576);
  const freeRamMb = Math.round(os.freemem() / 1048576);
  return { cpuCount, totalRamMb, freeRamMb };
}

export async function probeHardwareCapabilities({ force = false } = {}) {
  if (!force && _hwCache && Date.now() - _hwCache.ts < 30_000) {
    return _hwCache.data;
  }
  if (!force && _hwPromise) return _hwPromise;

  _hwPromise = (async () => {
    const { ffmpeg } = resolveBinaries();
    let gpuName = null;
    let vramTotalMb = 0;
    let vramFreeMb = 0;

    try {
      const nv = await runProcess('nvidia-smi', [
        '--query-gpu=name,memory.total,memory.free',
        '--format=csv,noheader,nounits',
      ], { timeoutMs: 3000 });
      if (nv.code === 0 && nv.stdout.trim()) {
        const parts = nv.stdout.trim().split(/\r?\n/)[0].split(',').map(s => s.trim());
        gpuName = parts[0] || null;
        vramTotalMb = Number(parts[1]) || 0;
        vramFreeMb = Number(parts[2]) || 0;
      }
    } catch {
      // nvidia-smi unavailable on CPU-only or AMD-only hosts.
    }

    const hwaccels = [];
    const encoders = [];
    if (ffmpeg) {
      try {
        const [ha, enc] = await Promise.all([
          runProcess(ffmpeg, ['-hide_banner', '-hwaccels'], { timeoutMs: 3000 }),
          runProcess(ffmpeg, ['-hide_banner', '-encoders'], { timeoutMs: 4000 }),
        ]);
        if (ha.code === 0) {
          for (const line of ha.stdout.split(/\r?\n/)) {
            const t = line.trim().toLowerCase();
            if (t && !t.startsWith('hardware')) hwaccels.push(t);
          }
        }
        if (enc.code === 0) {
          for (const name of ['h264_nvenc', 'h264_amf', 'h264_qsv', 'h264_mf']) {
            if (enc.stdout.includes(name)) encoders.push(name);
          }
        }
      } catch {
        // Non-fatal probe error.
      }
    }

    const data = {
      gpuName,
      vramTotalMb,
      vramFreeMb,
      hasCudaDecode: hwaccels.includes('cuda'),
      hasNvenc: encoders.includes('h264_nvenc'),
      hasAmf: encoders.includes('h264_amf'),
      encoders,
      hwaccels,
    };
    _hwCache = { ts: Date.now(), data };
    return data;
  })().finally(() => {
    _hwPromise = null;
  });

  return _hwPromise;
}

/**
 * Computes adaptive concurrency across CPU threads, live free RAM, and GPU VRAM.
 * Automatically scales up on idle multicore/GPU machines and throttles cleanly under RAM pressure.
 */
export async function computeResourcePlan({ refreshGpu = false, whisperCuda = false } = {}) {
  const cfg = getConfig();
  const mode = cfg.media.resourceMode || 'auto';
  const host = getHostMemorySnapshot();
  const hw = await probeHardwareCapabilities({ force: refreshGpu });

  const reserveThreads = mode === 'max' ? 1 : mode === 'eco' ? Math.max(2, Math.floor(host.cpuCount / 2)) : 2;
  const cpuBudget = Math.max(1, host.cpuCount - reserveThreads);
  const ramReserveMb = mode === 'max' ? 768 : mode === 'eco' ? 2560 : 1150;
  const usableRamMb = Math.max(512, host.freeRamMb - ramReserveMb);

  const encPref = cfg.media.encoder || 'auto';
  const useNvenc = encPref !== 'cpu' && (hw.hasNvenc || encPref === 'nvenc');
  const maxRenderCap = mode === 'max' ? 4 : mode === 'eco' ? 1 : 3;

  let renderWorkers;
  if (cfg.media.renderConcurrency > 0) {
    renderWorkers = cfg.media.renderConcurrency;
  } else if (useNvenc) {
    const vramWorkers = hw.vramFreeMb > 0 ? Math.max(1, Math.floor((hw.vramFreeMb - 420) / 500)) : 2;
    const ramWorkers = Math.max(1, Math.floor(usableRamMb / 560));
    const cpuWorkers = Math.max(1, Math.floor(cpuBudget / 3));
    renderWorkers = Math.max(1, Math.min(maxRenderCap, vramWorkers, ramWorkers, cpuWorkers));
  } else {
    const ramWorkers = Math.max(1, Math.floor(usableRamMb / 640));
    const cpuWorkers = Math.max(1, Math.floor(cpuBudget / 4));
    renderWorkers = Math.max(1, Math.min(maxRenderCap, ramWorkers, cpuWorkers));
  }

  const framingWorkers = cfg.media.framingConcurrency > 0
    ? cfg.media.framingConcurrency
    : Math.max(1, Math.min(mode === 'max' ? 8 : 5, Math.floor(cpuBudget / 2), Math.floor(usableRamMb / 320)));

  const whisperWorkers = cfg.whisper.workers > 0
    ? cfg.whisper.workers
    : whisperCuda
      ? 1
      : Math.max(1, Math.min(mode === 'max' ? 4 : 3, Math.floor(cpuBudget / 4), Math.floor(usableRamMb / 1050)));

  const jobConcurrency = cfg.media.jobConcurrency > 0
    ? cfg.media.jobConcurrency
    : (mode === 'eco' ? 1 : (usableRamMb >= 1800 && cpuBudget >= 6 ? 2 : 1));

  const ffmpegThreadsPerWorker = Math.max(2, Math.floor(cpuBudget / Math.max(1, renderWorkers)));

  return {
    mode,
    ...host,
    hw,
    cpuBudget,
    usableRamMb,
    renderWorkers,
    framingWorkers,
    whisperWorkers,
    jobConcurrency,
    ffmpegThreadsPerWorker,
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
    hasNvenc: plan.hw.hasNvenc,
    hasAmf: plan.hw.hasAmf,
    hasCudaDecode: plan.hw.hasCudaDecode,
    renderWorkers: plan.renderWorkers,
    framingWorkers: plan.framingWorkers,
    whisperWorkers: plan.whisperWorkers,
    jobConcurrency: plan.jobConcurrency,
  };
}
