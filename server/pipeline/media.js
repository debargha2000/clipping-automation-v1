import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { ensureDataDirs, resolveBinaries } from '../paths.js';
import {
  buildAssContent,
  buildClipCaptionCues,
  buildSrtContent,
  escapeFfmpegFilterPath,
} from '../subtitles.js';
import { analyzeDynamicCrop, buildDynamicCropFilter, resolveVideoDecodeArgs, resolveVideoEncoderArgs } from './framing.js';
import { detectAudioPeaks, probeMedia, probeWhisperRuntime } from './probe.js';
import { createFfmpegProgressParser } from './progress.js';
import { assertClipSeekSync } from './seek-guard.js';

export { detectAudioPeaks, probeMedia, probeWhisperRuntime };

export function prepareClipSubtitles(
  db,
  jobId,
  clips,
  transcript,
  { subtitleStyle = 'karaoke', showHookBanner = true } = {}
) {
  const { jobsDir } = ensureDataDirs();
  const subsDir = path.join(jobsDir, jobId, 'subs');
  fs.mkdirSync(subsDir, { recursive: true });
  const updSub = db.prepare('UPDATE clips SET subtitle_path = ? WHERE id = ?');

  for (const clip of clips) {
    const cues = buildClipCaptionCues({
      segments: transcript,
      clipStart: clip.start_sec,
      clipEnd: clip.end_sec,
    });
    const assText = buildAssContent({
      cues,
      hook: clip.hook,
      clipDuration: clip.duration_sec,
      subtitleStyle,
      showHookBanner,
    });
    const srtText = buildSrtContent({ cues });
    const assPath = path.join(subsDir, `${clip.id}.ass`);
    const srtPath = path.join(subsDir, `${clip.id}.srt`);
    fs.writeFileSync(assPath, assText, 'utf8');
    fs.writeFileSync(srtPath, srtText, 'utf8');
    updSub.run(assPath, clip.id);
    clip.subtitle_path = assPath;
  }
  return clips.length;
}

export function buildVideoFilter({ isPortrait, reframeMode, escapedAss, clipDuration = 0, dynamicCropExpr = null, dualSpeaker = false }) {
  const fade = Number(clipDuration) >= 3
    ? `,fade=t=in:st=0:d=0.14,fade=t=out:st=${(Number(clipDuration) - 0.18).toFixed(2)}:d=0.18`
    : '';
  if (isPortrait) {
    return `scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,unsharp=5:5:0.30:5:5:0.0,setsar=1${fade},ass='${escapedAss}'`;
  }
  if (reframeMode === 'dynamic_crop' && dualSpeaker) {
    return `split=2[lsrc][rsrc];[lsrc]crop=iw*0.44:ih*0.86:iw*0.03:ih*0.07,scale=1080:960:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:960[top];[rsrc]crop=iw*0.44:ih*0.86:iw*0.53:ih*0.07,scale=1080:960:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:960[bot];[top][bot]vstack=inputs=2,unsharp=5:5:0.30:5:5:0.0,setsar=1${fade},ass='${escapedAss}'`;
  }
  if (reframeMode === 'dynamic_crop' && dynamicCropExpr) {
    return `${dynamicCropExpr},scale=1080:1920:flags=lanczos,unsharp=5:5:0.35:5:5:0.0,setsar=1${fade},ass='${escapedAss}'`;
  }
  if (reframeMode === 'center_crop' || reframeMode === 'dynamic_crop') {
    return `scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,unsharp=5:5:0.35:5:5:0.0,setsar=1${fade},ass='${escapedAss}'`;
  }
  if (reframeMode === 'split_screen') {
    return `split=2[topsrc][botsrc];[topsrc]crop=iw*0.32:ih*0.36:0:0,scale=1080:680:force_original_aspect_ratio=increase,crop=1080:680[cam];[botsrc]scale=1080:1240:force_original_aspect_ratio=increase,crop=1080:1240[main];[cam][main]vstack=inputs=2,setsar=1${fade},ass='${escapedAss}'`;
  }
  return `split=2[bg][fg];[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:6,eq=brightness=-0.12[bgb];[fg]scale=1080:-2:force_original_aspect_ratio=decrease:flags=lanczos[fgs];[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1${fade},ass='${escapedAss}'`;
}

export function selectClipsToRender(clips, job) {
  const policy = String(job?.render_policy || 'top_n');
  if (policy === 'on_demand') return new Set();
  if (policy === 'all') return new Set(clips.map(c => c.id));
  const topN = Math.max(0, Math.min(200, Number(job?.render_top_n ?? 6)));
  if (topN === 0 || clips.length === 0) return new Set();
  if (clips.length <= topN) return new Set(clips.map(c => c.id));

  // Stratified pick across timeline buckets when many candidates exist so Top-N
  // spans early, mid, and late parts of a long stream instead of clustering near 0:00.
  const picked = new Set();
  if (clips.length > topN * 1.5 && topN >= 3) {
    const starts = clips.map(c => Number(c.start_sec) || 0);
    const minT = Math.min(...starts);
    const span = Math.max(1, Math.max(...starts) - minT);
    const bucketCount = Math.min(topN, 5);
    for (let b = 0; b < bucketCount && picked.size < topN; b++) {
      const lo = minT + (span * b) / bucketCount;
      const hi = b === bucketCount - 1 ? minT + span + 1 : minT + (span * (b + 1)) / bucketCount;
      const best = clips
        .filter(c => Number(c.start_sec) >= lo && Number(c.start_sec) < hi && !picked.has(c.id))
        .sort((a, b2) => Number(b2.score) - Number(a.score))[0];
      if (best) picked.add(best.id);
    }
  }
  const ranked = [...clips].sort((a, b) => (Number(b.score) - Number(a.score)) || (Number(a.start_sec) - Number(b.start_sec)));
  for (const c of ranked) {
    if (picked.size >= topN) break;
    picked.add(c.id);
  }
  return picked;
}

export async function renderSingleClip({ sourcePath, clip, outputPath, subtitlePath, videoWidth, videoHeight, reframeMode, cropPlan = null, renderThreads = 0, onChild = null, onProgress = null }) {
  const { ffmpeg } = resolveBinaries();
  if (!ffmpeg) throw new Error('ffmpeg binary not found');
  if (!subtitlePath || !fs.existsSync(subtitlePath)) {
    throw new Error(`Clip ${clip.id} has no subtitle file; run the edit stage first.`);
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const startSec = Math.max(0, Number(clip.start_sec));
  const meta = await probeMedia(sourcePath, { onChild });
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
  if (!isPortrait && reframeMode === 'dynamic_crop') {
    framing = framing || await analyzeDynamicCrop({
      sourcePath, startSec, durationSec, videoWidth: srcW, videoHeight: srcH, onChild,
    });
    dynamicCropExpr = buildDynamicCropFilter(framing.keyframes, framing.medianX);
  }
  const useDualSpeaker = Boolean(!isPortrait && framing?.dualSpeaker && srcW / Math.max(1, srcH) >= 1.55);

  const videoFilter = buildVideoFilter({
    isPortrait, reframeMode, escapedAss, clipDuration: durationSec, dynamicCropExpr, dualSpeaker: useDualSpeaker,
  });
  const decodeArgs = await resolveVideoDecodeArgs();
  const encoderArgs = await resolveVideoEncoderArgs({ renderThreads });

  const runEncode = (dArgs, vArgs, vfExpr = videoFilter, useLoudnorm = true) => {
    const args = [
      '-y', ...dArgs, '-ss', startSec.toFixed(3), '-i', path.resolve(sourcePath), '-t', durationSec.toFixed(3),
      '-map', '0:v:0', '-map', '0:a:0', '-vf', vfExpr,
    ];
    if (renderThreads > 0) args.push('-filter_threads', String(Math.max(1, Math.min(4, renderThreads))));
    if (durationSec >= 1.5) {
      const fadeOutAt = Math.max(0.2, durationSec - 0.14).toFixed(2);
      const af = useLoudnorm
        ? `loudnorm=I=-16:TP=-1.5:LRA=11,afade=t=in:st=0:d=0.05,afade=t=out:st=${fadeOutAt}:d=0.14`
        : `afade=t=in:st=0:d=0.05,afade=t=out:st=${fadeOutAt}:d=0.14`;
      args.push('-af', af);
    }
    args.push(
      '-ac', '2', ...vArgs, '-fps_mode', 'cfr', '-avoid_negative_ts', 'make_zero',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-movflags', '+faststart',
      ...(onProgress ? ['-progress', 'pipe:1', '-nostats'] : []),
      path.resolve(outputPath)
    );
    const parser = onProgress ? createFfmpegProgressParser(durationSec, info => onProgress(info)) : null;
    return runProcess(ffmpeg, args, {
      cwd: assCwd,
      onChild,
      idleTimeoutMs: getConfig().media.ffmpegIdleTimeoutMs,
      ...(parser ? { onStdout: parser } : {}),
    });
  };

  let res = await runEncode(decodeArgs, encoderArgs);
  const cpuFallbackArgs = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', ...(renderThreads > 0 ? ['-threads', String(renderThreads)] : [])];
  if ((res.code !== 0 || !fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) && (decodeArgs.length > 0 || encoderArgs.includes('h264_nvenc') || encoderArgs.includes('h264_amf'))) {
    try { fs.unlinkSync(outputPath); } catch {}
    res = await runEncode([], cpuFallbackArgs);
  }
  if (res.code !== 0 || !fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
    try { fs.unlinkSync(outputPath); } catch {}
    const safeFilter = buildVideoFilter({ isPortrait, reframeMode: isPortrait ? 'center_crop' : 'blur_fit', escapedAss, clipDuration: durationSec });
    res = await runEncode([], cpuFallbackArgs, safeFilter, false);
  }

  if (res.code !== 0 || !fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
    throw new Error(`FFmpeg render failed for clip ${clip.id}: ${res.stderr.slice(-500)}`);
  }
}
