import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { PROJECT_ROOT, ensureDataDirs, resolveBinaries } from '../paths.js';
import {
  buildAssContent,
  buildClipCaptionCues,
  buildSrtContent,
  escapeFfmpegFilterPath,
} from '../subtitles.js';

let _whisperRuntimeCache = null;
let _whisperProbePromise = null;

export async function probeWhisperRuntime({ force = false } = {}) {
  const { python } = resolveBinaries();
  const model = getConfig().whisper.model;
  if (!python) {
    return { available: false, device: 'unavailable', cuda: false, model };
  }
  if (!force && _whisperRuntimeCache) return _whisperRuntimeCache;
  if (!_whisperProbePromise) {
    const scriptDir = path.join(PROJECT_ROOT, 'scripts');
    _whisperProbePromise = runProcess(python, [
      '-c',
      'import sys; sys.path.insert(0, sys.argv[1]); import transcribe; print("cuda" if transcribe._can_use_cuda() else "cpu_int8")',
      scriptDir,
    ])
      .then(res => {
        const out = String(res.stdout || '').trim();
        const cuda = out === 'cuda';
        _whisperRuntimeCache = {
          available: res.code === 0,
          device: res.code === 0 ? (cuda ? 'cuda' : 'cpu_int8') : 'unavailable',
          cuda,
          model,
        };
        return _whisperRuntimeCache;
      })
      .catch(() => ({ available: false, device: 'unavailable', cuda: false, model }))
      .finally(() => { _whisperProbePromise = null; });
  }
  return _whisperProbePromise;
}

export async function probeMedia(filePath, { onChild = null } = {}) {
  const { ffprobe } = resolveBinaries();
  if (!ffprobe) throw new Error('ffprobe binary not found');
  const res = await runProcess(ffprobe, [
    '-v', 'error',
    '-show_entries', 'format=duration,size:stream=codec_type,width,height:stream_side_data=side_type,rotation',
    '-of', 'json',
    filePath,
  ], { onChild });
  if (res.code !== 0) {
    throw new Error(`ffprobe failed: ${res.stderr.trim() || 'invalid media file'}`);
  }
  const info = JSON.parse(res.stdout || '{}');
  const streams = Array.isArray(info.streams) ? info.streams : [];
  const videoStream = streams.find(s => s.codec_type === 'video');
  const audioStream = streams.find(s => s.codec_type === 'audio');
  const durationSec = Number(info.format?.duration || 0);
  if (!videoStream || !Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error('Source does not contain a valid playable video stream');
  }
  let width = Number(videoStream.width || 0);
  let height = Number(videoStream.height || 0);
  const sideData = Array.isArray(videoStream.side_data_list) ? videoStream.side_data_list : [];
  const rotation = Number(sideData.find(s => Number(s.rotation) !== 0)?.rotation || 0);
  if (Math.abs(rotation) === 90 && width > 0 && height > 0) {
    [width, height] = [height, width];
  }
  return {
    durationSec,
    width,
    height,
    hasAudio: Boolean(audioStream),
  };
}

export async function detectAudioPeaks(wavPath, { onChild = null } = {}) {
  const { ffprobe } = resolveBinaries();
  if (!ffprobe) return [];
  try {
    const escaped = path.basename(wavPath).replace(/'/g, "\\'");
    const res = await runProcess(ffprobe, [
      '-v', 'error',
      '-f', 'lavfi',
      '-i', `amovie='${escaped}',asetnsamples=n=16000,astats=metadata=1:reset=1`,
      '-show_entries', 'frame=pkt_pts_time:frame_tags=lavfi.astats.Overall.RMS_level',
      '-of', 'csv=p=0',
    ], { cwd: path.dirname(path.resolve(wavPath)), onChild });
    if (res.code !== 0) return [];
    const samples = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      const [tStr, dbStr] = line.split(',');
      const t = Number(tStr);
      const db = Number(dbStr);
      if (Number.isFinite(t) && Number.isFinite(db) && db > -24) {
        samples.push({ t, db });
      }
    }
    samples.sort((a, b) => b.db - a.db);
    const peaks = [];
    for (const s of samples) {
      if (peaks.length >= 40) break;
      if (!peaks.some(p => Math.abs(p - s.t) < 2.5)) {
        peaks.push(Number(s.t.toFixed(2)));
      }
    }
    return peaks.sort((a, b) => a - b);
  } catch {
    return [];
  }
}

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

export function buildVideoFilter({ isPortrait, reframeMode, escapedAss }) {
  if (isPortrait || reframeMode === 'center_crop') {
    return `setpts=PTS-STARTPTS,scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,ass='${escapedAss}'`;
  }
  if (reframeMode === 'split_screen') {
    return `setpts=PTS-STARTPTS,split=2[topsrc][botsrc];[topsrc]crop=iw*0.32:ih*0.36:0:0,scale=1080:680:force_original_aspect_ratio=increase,crop=1080:680[cam];[botsrc]scale=1080:1240:force_original_aspect_ratio=increase,crop=1080:1240[main];[cam][main]vstack=inputs=2,setsar=1,ass='${escapedAss}'`;
  }
  return `setpts=PTS-STARTPTS,split=2[bg][fg];[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:6,eq=brightness=-0.12[bgb];[fg]scale=1080:-2:force_original_aspect_ratio=decrease[fgs];[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1,ass='${escapedAss}'`;
}

export function selectClipsToRender(clips, job) {
  const policy = String(job?.render_policy || 'top_n');
  if (policy === 'on_demand') return new Set();
  if (policy === 'all') return new Set(clips.map(c => c.id));
  const topN = Math.max(0, Math.min(200, Number(job?.render_top_n ?? 6)));
  if (topN === 0) return new Set();
  const ranked = [...clips].sort((a, b) => (Number(b.score) - Number(a.score)) || (Number(a.start_sec) - Number(b.start_sec)));
  return new Set(ranked.slice(0, topN).map(c => c.id));
}

export async function renderSingleClip({ sourcePath, clip, outputPath, subtitlePath, videoWidth, videoHeight, reframeMode, onChild = null }) {
  const { ffmpeg } = resolveBinaries();
  if (!ffmpeg) throw new Error('ffmpeg binary not found');
  if (!subtitlePath) throw new Error(`Clip ${clip.id} has no subtitle file; run the edit stage first.`);

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const startSec = Math.max(0, Number(clip.start_sec));
  const durationSec = Math.max(1, Number(clip.end_sec) - startSec);
  const escapedAss = escapeFfmpegFilterPath(path.basename(subtitlePath));
  const assCwd = path.dirname(path.resolve(subtitlePath));

  const isPortrait = Number(videoWidth) > 0 && Number(videoHeight) > 0 && Number(videoWidth) <= Number(videoHeight);
  const videoFilter = buildVideoFilter({ isPortrait, reframeMode, escapedAss });

  const audioFilter = durationSec >= 1.5
    ? 'asetpts=PTS-STARTPTS,loudnorm=I=-16:TP=-1.5:LRA=11'
    : 'asetpts=PTS-STARTPTS';

  const res = await runProcess(ffmpeg, [
    '-y',
    '-ss', startSec.toFixed(3),
    '-i', path.resolve(sourcePath),
    '-t', durationSec.toFixed(3),
    '-vf', videoFilter,
    '-af', audioFilter,
    '-ac', '2',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '22',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-ar', '44100',
    '-movflags', '+faststart',
    path.resolve(outputPath),
  ], { cwd: assCwd, onChild, idleTimeoutMs: getConfig().media.ffmpegIdleTimeoutMs });

  if (res.code !== 0 || !fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
    throw new Error(`FFmpeg render failed for clip ${clip.id}: ${res.stderr.slice(-500)}`);
  }
}
