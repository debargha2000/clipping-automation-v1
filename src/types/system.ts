import type { HermesCliInfo } from './hermes';

export type HealthInfo = {
  ok: boolean;
  storage: string;
  binaries: {
    ffmpeg: boolean;
    ffprobe: boolean;
    ytdlp: boolean;
    python: boolean;
    hermes: boolean;
  };
  hermes: HermesCliInfo;
  whisper?: {
    available: boolean;
    device: string;
    cuda: boolean;
    model: string;
  };
  resources?: {
    mode: string;
    cpuCount: number;
    cpuModel: string;
    totalRamMb: number;
    freeRamMb: number;
    gpuName: string | null;
    vramTotalMb: number;
    vramFreeMb: number;
    gpuUtilPct?: number;
    encoderUtilPct?: number;
    hasNvenc: boolean;
    hasAmf: boolean;
    hasCudaDecode: boolean;
    hasScaleCuda?: boolean;
    nvencProfile?: {
      preset: string;
      cq: number;
      tuneHq: boolean;
      lookahead: number;
      tier: string;
    } | null;
    renderWorkers: number;
    framingWorkers: number;
    whisperWorkers: number;
    jobConcurrency: number;
  };
  counts: {
    jobs: number;
    clips: number;
    feedback: number;
  };
};
