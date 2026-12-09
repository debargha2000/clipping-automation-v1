import fs from 'node:fs';
import path from 'node:path';
import { ensureDataDirs } from '../paths.js';
import { buildAssContent, buildClipCaptionCues, buildSrtContent } from '../subtitles.js';

export function prepareClipSubtitles(
  db,
  jobId,
  clips,
  transcript,
  { subtitleStyle = 'karaoke', showHookBanner = true, jobsDir = null } = {}
) {
  const subsDir = path.join(jobsDir || ensureDataDirs().jobsDir, jobId, 'subs');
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

export function buildVideoFilter({
  isPortrait,
  reframeMode,
  escapedAss,
  clipDuration = 0,
  dynamicCropExpr = null,
  dualSpeaker = false,
  webcamBox = null,
  useCudaScale = false,
}) {
  const fade = Number(clipDuration) >= 3
    ? `,fade=t=in:st=0:d=0.14,fade=t=out:st=${(Number(clipDuration) - 0.18).toFixed(2)}:d=0.18`
    : '';
  if (isPortrait) {
    if (useCudaScale) {
      return `scale_cuda=1080:1920:force_original_aspect_ratio=increase:interp_algo=lanczos:format=nv12,hwdownload,format=nv12,crop=1080:1920,unsharp=3:3:0.30:3:3:0.0,setsar=1${fade},ass='${escapedAss}'`;
    }
    return `scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,unsharp=3:3:0.30:3:3:0.0,setsar=1${fade},ass='${escapedAss}'`;
  }
  if (reframeMode === 'dynamic_crop' && dualSpeaker) {
    return `split=2[lsrc][rsrc];[lsrc]crop=iw*0.44:ih*0.86:iw*0.03:ih*0.07,unsharp=3:3:0.30:3:3:0.0,scale=1080:960:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:960[top];[rsrc]crop=iw*0.44:ih*0.86:iw*0.53:ih*0.07,unsharp=3:3:0.30:3:3:0.0,scale=1080:960:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:960[bot];[top][bot]vstack=inputs=2,setsar=1${fade},ass='${escapedAss}'`;
  }
  if (reframeMode === 'dynamic_crop' && dynamicCropExpr) {
    return `${dynamicCropExpr},unsharp=5:5:0.35:5:5:0.0,scale=1080:1920:flags=lanczos,setsar=1${fade},ass='${escapedAss}'`;
  }
  if (reframeMode === 'center_crop' || reframeMode === 'dynamic_crop') {
    return `crop=trunc(ih*9/16/2)*2:ih:'trunc((iw-ow)/2)':0,unsharp=5:5:0.35:5:5:0.0,scale=1080:1920:flags=lanczos,setsar=1${fade},ass='${escapedAss}'`;
  }
  if (reframeMode === 'split_screen') {
    const cx = Math.max(0, Math.min(0.68, Number(webcamBox?.x ?? 0))).toFixed(2);
    const cy = Math.max(0, Math.min(0.64, Number(webcamBox?.y ?? 0))).toFixed(2);
    const cw = Math.max(0.22, Math.min(0.45, Number(webcamBox?.w ?? 0.32))).toFixed(2);
    const ch = Math.max(0.25, Math.min(0.45, Number(webcamBox?.h ?? 0.36))).toFixed(2);
    const camXExpr = cx === '0.00' ? '0' : `iw*${cx}`;
    const camYExpr = cy === '0.00' ? '0' : `ih*${cy}`;
    return `split=2[topsrc][botsrc];[topsrc]crop=iw*${cw}:ih*${ch}:${camXExpr}:${camYExpr},scale=1080:680:force_original_aspect_ratio=increase,crop=1080:680[cam];[botsrc]scale=1080:1240:force_original_aspect_ratio=increase,crop=1080:1240[main];[cam][main]vstack=inputs=2,setsar=1${fade},ass='${escapedAss}'`;
  }
  return `split=2[bg][fg];[bg]crop=trunc(ih*9/16/2)*2:ih:'trunc((iw-ow)/2)':0,scale=270:480:flags=bilinear,boxblur=6:2,eq=brightness=-0.12,scale=1080:1920:flags=bilinear[bgb];[fg]scale=1080:-2:force_original_aspect_ratio=decrease:flags=lanczos[fgs];[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1${fade},ass='${escapedAss}'`;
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
