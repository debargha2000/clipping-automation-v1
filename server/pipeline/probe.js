import path from 'node:path';
import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { PROJECT_ROOT, resolveBinaries } from '../paths.js';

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
      'import sys; sys.path.insert(0, sys.argv[1]); import audio_decode; audio_decode.register_cuda_dlls(); print("cuda" if audio_decode.can_use_cuda() else "cpu_int8")',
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
    '-show_entries', 'format=duration,size,start_time:format_tags:stream=codec_type,width,height:stream_side_data=side_type,rotation',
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
  const rawTags = JSON.stringify(info.format?.tags || {});
  const isVerticalLive = Boolean(
    (width > 0 && height > 0 && width <= height && height / Math.max(1, width) >= 1.6)
    || /vertical[\s_-]*live|dual[\s_-]*format/i.test(rawTags),
  );
  return {
    durationSec,
    width,
    height,
    hasAudio: Boolean(audioStream),
    startTime: Number(info.format?.start_time || 0) || 0,
    isVerticalLive,
  };
}

export function selectSpacedAudioPeaks(samples, { limit = 40, minGapSec = 2.5 } = {}) {
  const sorted = [...(samples || [])]
    .filter(s => Number.isFinite(Number(s?.t)) && Number.isFinite(Number(s?.db)))
    .sort((a, b) => Number(b.db) - Number(a.db));
  const peaks = [];
  for (const s of sorted) {
    if (peaks.length >= limit) break;
    const t = Number(s.t);
    if (!peaks.some(p => Math.abs(p - t) < minGapSec)) peaks.push(Number(t.toFixed(2)));
  }
  return peaks.sort((a, b) => a - b);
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
      if (Number.isFinite(t) && Number.isFinite(db) && db > -24) samples.push({ t, db });
    }
    return selectSpacedAudioPeaks(samples, { limit: 40, minGapSec: 2.5 });
  } catch {
    return [];
  }
}
