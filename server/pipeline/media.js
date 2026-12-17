import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../config.js';
import { removeFileSafeSync, runProcess } from '../infra/process.js';
import { resolveBinaries } from '../paths.js';
import { escapeFfmpegFilterPath } from '../subtitles.js';
import {
  analyzeDynamicCrop,
  analyzeSpeakerAwareCrop,
  buildDynamicCropFilter,
  resolveCpuFallbackArgs,
  resolveVideoDecodeArgs,
  resolveVideoEncoderArgs,
} from './framing.js';
import { buildVideoFilter, prepareClipSubtitles, selectClipsToRender } from './media-filters.js';
import { buildComposeFilterSpec } from './media-compose.js';
import { detectAudioPeaks, probeMedia, probeWhisperRuntime } from './probe.js';
import { createFfmpegProgressParser } from './progress.js';
import { verifyRenderedOutput } from './rendered-output-check.js';
import { probeHardwareCapabilities } from './resources.js';
import { assertClipSeekSync } from './seek-guard.js';

export { buildVideoFilter, detectAudioPeaks, prepareClipSubtitles, probeMedia, probeWhisperRuntime, selectClipsToRender };

export async function renderSingleClip({
  sourcePath,
  clip,
  outputPath,
  subtitlePath,
  videoWidth,
  videoHeight,
  reframeMode,
  cropPlan = null,
  renderThreads = 0,
  sourceMeta = null,
  jobDir = null,
  brandKit = null,
  introMeta = null,
  outroMeta = null,
  overlays = [],
  voiceover = null,
  animatedOverlayPath = null,
  diarizedSpeakerCount = 0,
  acquireEncodeSlot = null,
  onChild = null,
  onProgress = null,
}) {
  const { ffmpeg } = resolveBinaries();
  if (!ffmpeg) throw new Error('ffmpeg binary not found');
  if (!subtitlePath || !fs.existsSync(subtitlePath)) {
    throw new Error(`Clip ${clip.id} has no subtitle file; run the edit stage first.`);
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const startSec = Math.max(0, Number(clip.start_sec));
  const meta = sourceMeta || await probeMedia(sourcePath, { onChild });
  const clampedEnd = meta.durationSec > 0 ? Math.min(meta.durationSec, Number(clip.end_sec)) : Number(clip.end_sec);
  const durationSec = Math.max(1, clampedEnd - startSec);
  const escapedAss = escapeFfmpegFilterPath(path.basename(subtitlePath));
  const assCwd = path.dirname(path.resolve(subtitlePath));

  await assertClipSeekSync(sourcePath, startSec, durationSec, {
    baseStartTime: meta.startTime || 0,
    sourceDuration: meta.durationSec,
    onChild,
  });

  const srcW = Number(meta.width || videoWidth);
  const srcH = Number(meta.height || videoHeight);
  const isPortrait = srcW > 0 && srcH > 0 && srcW <= srcH;

  let framing = cropPlan;
  let dynamicCropExpr = null;
  if (!isPortrait && (reframeMode === 'dynamic_crop' || reframeMode === 'split_screen' || reframeMode === 'speaker_aware')) {
    if (reframeMode === 'speaker_aware') {
      framing = framing || await analyzeSpeakerAwareCrop({
        sourcePath, startSec, durationSec, videoWidth: srcW, videoHeight: srcH, jobDir, clipId: clip.id, onChild,
        diarizedSegments: clip.diarizedSegments || []
      });
    } else {
      framing = framing || await analyzeDynamicCrop({
        sourcePath, startSec, durationSec, videoWidth: srcW, videoHeight: srcH, jobDir, clipId: clip.id, onChild,
      });
    }
    if (reframeMode === 'dynamic_crop' || reframeMode === 'speaker_aware') {
      dynamicCropExpr = buildDynamicCropFilter(framing.keyframes, framing.medianX);
    }
  }
  const useDualSpeaker = Boolean(!isPortrait && (framing?.dualSpeaker || (diarizedSpeakerCount >= 2 && (reframeMode === 'dynamic_crop' || reframeMode === 'speaker_aware'))) && srcW / Math.max(1, srcH) >= 1.55);

  const hw = await probeHardwareCapabilities();
  const hasStudioCompose = Boolean(overlays.length > 0 || voiceover?.audio_path || animatedOverlayPath || brandKit?.logo_path || brandKit?.intro_path || brandKit?.outro_path);
  const useCudaFilter = Boolean(!hasStudioCompose && isPortrait && getConfig().media.encoder !== 'cpu' && hw.hasCudaDecode && hw.hasNvenc && hw.hasScaleCuda);
  const videoFilter = buildVideoFilter({
    isPortrait,
    reframeMode,
    escapedAss,
    fontsDir: brandKit?.fonts_dir || null,
    clipDuration: durationSec,
    dynamicCropExpr,
    dualSpeaker: useDualSpeaker,
    diarizedSpeakerCount,
    splitLayout: framing?.dualSpeakerLayout || null,
    webcamBox: framing?.webcamBox || null,
  });
  const cudaFilter = useCudaFilter
    ? buildVideoFilter({ isPortrait, reframeMode, escapedAss, fontsDir: brandKit?.fonts_dir || null, clipDuration: durationSec, useCudaScale: true })
    : null;
  const decodeArgs = await resolveVideoDecodeArgs({ hwaccelOutputCuda: useCudaFilter });

  let expectedDurationSec = durationSec;
  const runEncodePass = async (dArgs, vArgs, vfExpr = videoFilter, useLoudnorm = true, threads = renderThreads) => {
    const fadeOutAt = Math.max(0.2, durationSec - 0.14).toFixed(2);
    const afBase = durationSec >= 1.5
      ? (useLoudnorm
        ? `loudnorm=I=-16:TP=-1.5:LRA=11,afade=t=in:st=0:d=0.05,afade=t=out:st=${fadeOutAt}:d=0.14`
        : `afade=t=in:st=0:d=0.05,afade=t=out:st=${fadeOutAt}:d=0.14`)
      : '';
    const spec = hasStudioCompose
      ? buildComposeFilterSpec({ baseVideoChain: vfExpr, audioBaseFilter: afBase, clipDuration: durationSec, escapedAss, brandKit, introMeta, outroMeta, overlays, voiceover, animatedOverlayPath })
      : null;
    expectedDurationSec = spec?.expectedDurationSec || durationSec;
    const args = spec
      ? ['-y', ...(useCudaFilter ? [] : dArgs), '-ss', startSec.toFixed(3), '-t', durationSec.toFixed(3), '-i', path.resolve(sourcePath), ...spec.extraInputs, '-filter_complex', spec.filterComplex, ...spec.mapArgs]
      : ['-y', ...dArgs, '-ss', startSec.toFixed(3), '-i', path.resolve(sourcePath), '-t', durationSec.toFixed(3), '-map', '0:v:0', '-map', '0:a:0', '-vf', vfExpr, ...(afBase ? ['-af', afBase] : [])];
    if (threads > 0) args.push('-filter_threads', String(Math.max(1, Math.min(4, threads))));
    args.push(
      '-ac', '2', ...vArgs, '-fps_mode', 'cfr', '-avoid_negative_ts', 'make_zero',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-movflags', '+faststart',
      ...(onProgress ? ['-progress', 'pipe:1', '-nostats'] : []),
      path.resolve(outputPath)
    );
    const parser = onProgress ? createFfmpegProgressParser(durationSec, info => onProgress(info)) : null;
    return runProcess(ffmpeg, args, {
      cwd: assCwd, onChild, timeoutMs: getConfig().media.renderTimeoutMs || 0,
      idleTimeoutMs: getConfig().media.ffmpegIdleTimeoutMs, ...(parser ? { onStdout: parser } : {}),
    });
  };

  const encodeNonEmpty = r => r.code === 0 && fs.existsSync(outputPath) && (() => { try { return fs.statSync(outputPath).size > 0; } catch { return false; } })();
  const withSlot = fn => (acquireEncodeSlot ? acquireEncodeSlot(fn) : fn(null));
  const hasGpuEnc = vArgs => ['h264_nvenc', 'h264_amf', 'h264_qsv'].some(enc => vArgs.includes(enc));
  const codecOf = vArgs => {
    const idx = Array.isArray(vArgs) ? vArgs.indexOf('-c:v') : -1;
    return idx >= 0 && vArgs[idx + 1] ? String(vArgs[idx + 1]) : 'libx264';
  };

  let encoderUsed = 'libx264';
  let primaryWantedGpu = false;
  const fallbackWarnings = [];

  let res = await withSlot(async livePlan => {
    const effThreads = livePlan?.ffmpegThreadsPerWorker || renderThreads;
    const encArgs = await resolveVideoEncoderArgs({ renderThreads: effThreads, resourcePlan: livePlan });
    encoderUsed = codecOf(encArgs);
    primaryWantedGpu = hasGpuEnc(encArgs);
    const primaryVf = cudaFilter || videoFilter;
    let r = await runEncodePass(decodeArgs, encArgs, primaryVf, true, effThreads);
    if (!encodeNonEmpty(r) && decodeArgs.length > 0 && primaryWantedGpu) {
      removeFileSafeSync(outputPath);
      r = await runEncodePass([], encArgs, videoFilter, true, effThreads);
    }
    return r;
  });

  const runFullQa = async () => verifyRenderedOutput(outputPath, { expectedDurationSec });
  let outputVerification = null;
  let outputVerificationError = null;
  const checkOutput = async r => {
    if (!encodeNonEmpty(r)) {
      outputVerificationError = new Error('FFmpeg encoding failed or output was empty.');
      return false;
    }
    try {
      outputVerification = await runFullQa();
      outputVerificationError = null;
      return true;
    } catch (err) {
      outputVerificationError = err;
      outputVerification = null;
      return false;
    }
  };
  const retryPass = async (buildArgs, vf = videoFilter, useLoudnorm = true) => {
    removeFileSafeSync(outputPath);
    res = await withSlot(lp => {
      const th = lp?.ffmpegThreadsPerWorker || renderThreads;
      return Promise.resolve(buildArgs(th, lp)).then(vArgs => {
        encoderUsed = codecOf(vArgs);
        return runEncodePass([], vArgs, vf, useLoudnorm, th);
      });
    });
    return checkOutput(res);
  };

  let outputOk = await checkOutput(res);
  const encProbe = await resolveVideoEncoderArgs({ renderThreads });
  if (!outputOk && decodeArgs.length > 0 && hasGpuEnc(encProbe)) {
    outputOk = await retryPass((th, lp) => resolveVideoEncoderArgs({ renderThreads: th, resourcePlan: lp }));
  }
  if (!outputOk && (decodeArgs.length > 0 || hasGpuEnc(encProbe))) {
    const cpuOk = await retryPass(resolveCpuFallbackArgs);
    if (cpuOk && primaryWantedGpu) {
      fallbackWarnings.push(`Fell back from GPU (${codecOf(encProbe)}) to CPU (libx264) for clip compatibility.`);
    }
    outputOk = cpuOk;
  }
  if (!outputOk) {
    const safeFilter = buildVideoFilter({ isPortrait, reframeMode: isPortrait ? 'center_crop' : 'blur_fit', escapedAss, clipDuration: durationSec });
    outputOk = await retryPass(resolveCpuFallbackArgs, safeFilter, false);
    if (outputOk) {
      if (primaryWantedGpu) {
        fallbackWarnings.push(`Fell back from GPU (${codecOf(encProbe)}) to CPU (libx264) for clip compatibility.`);
      }
      fallbackWarnings.push('Rendered using safe compatibility filter without loudnorm normalization.');
    }
  }
  if (!outputOk) {
    removeFileSafeSync(outputPath);
    const verification = outputVerificationError?.message ? ` ${outputVerificationError.message}` : '';
    throw new Error(`FFmpeg render failed for clip ${clip.id}:${verification} ${res.stderr.slice(-500)}`.trim());
  }
  return { verification: outputVerification, encoderUsed, fallbackWarnings: [...new Set(fallbackWarnings)] };
}
