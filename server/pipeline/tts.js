import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../config.js';
import { runProcess, removeFileSafeSync, renameWithRetrySync } from '../infra/process.js';
import { getDataDirs, resolveBinaries } from '../paths.js';
import { buildAssContent, buildSrtContent } from '../subtitles.js';
import { buildVoiceoverScript, generateClipVoiceover } from './voiceover.js';
import { translateSegments } from './translate.js';

export async function dubClipMultilingual(db, {
  clip,
  transcript = [],
  targetLanguage = 'es',
  dualAudio = false,
  jobsDir = null,
  hermesInvoke = null,
} = {}) {
  const start = Number(clip.start_sec) || 0;
  const end = Number(clip.end_sec) || start + (Number(clip.duration_sec) || 10);
  const overlapping = (transcript || []).filter(s => Number(s.end_sec ?? s.end) > start && Number(s.start_sec ?? s.start) < end);
  const translated = await translateSegments({
    segments: overlapping.length > 0 ? overlapping : [{ start_sec: start, end_sec: end, text: buildVoiceoverScript({ clip, transcript }) }],
    targetLanguage,
    glossaryPath: getConfig().dubbing?.glossaryPath,
    hermesInvoke,
  });

  const dubText = translated.map(t => t.text).join(' ').trim() || clip.hook || 'Highlight';
  const vo = await generateClipVoiceover(db, {
    clip,
    scriptText: dubText,
    transcript: translated,
    language: targetLanguage,
    voice: getConfig().dubbing?.ttsEngine || 'piper',
    jobsDir,
  });

  const dubDir = path.join(jobsDir || getDataDirs().jobsDir, clip.job_id, 'dubs', targetLanguage);
  fs.mkdirSync(dubDir, { recursive: true });
  const cues = translated.map(t => ({
    start: Math.max(0, t.start_sec - start),
    end: Math.max(0.4, t.end_sec - start),
    text: dualAudio && t.original_text ? `${t.text}\n${t.original_text}` : t.text,
    words: [],
  }));
  const srtPath = path.join(dubDir, `${clip.id}.srt`);
  const assPath = path.join(dubDir, `${clip.id}.ass`);
  fs.writeFileSync(srtPath, buildSrtContent({ cues }), 'utf8');
  fs.writeFileSync(assPath, buildAssContent({ cues, hook: clip.hook, clipDuration: clip.duration_sec, subtitleStyle: clip.subtitle_style || 'karaoke' }), 'utf8');

  let dualAudioVideoPath = null;
  if (dualAudio && clip.render_path && fs.existsSync(clip.render_path)) {
    const outMp4 = path.join(dubDir, `${clip.id}.dual.mp4`);
    await muxDualAudioMp4({ videoPath: clip.render_path, dubAudioPath: vo.audio_path, outPath: outMp4, language: targetLanguage }).catch(() => {});
    if (fs.existsSync(outMp4)) dualAudioVideoPath = outMp4;
  }

  return {
    ok: true,
    language: targetLanguage,
    translatedSegments: translated.length,
    voiceover: vo,
    srtPath,
    assPath,
    dualAudioVideoPath,
    translations: translated,
  };
}

export async function muxDualAudioMp4({ videoPath, dubAudioPath, outPath, language = 'es', onChild = null }) {
  const { ffmpeg } = resolveBinaries();
  if (!ffmpeg) throw new Error('ffmpeg binary required for dual-audio mux');
  const tmpOut = `${outPath}.${Date.now()}.tmp.mp4`;
  const res = await runProcess(ffmpeg, [
    '-y', '-i', path.resolve(videoPath), '-i', path.resolve(dubAudioPath),
    '-map', '0:v:0', '-map', '0:a:0', '-map', '1:a:0',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k',
    '-metadata:s:a:1', `language=${String(language).slice(0, 3)}`,
    '-shortest', tmpOut,
  ], { onChild, timeoutMs: 60_000 });
  if (res.code !== 0 || !fs.existsSync(tmpOut)) {
    removeFileSafeSync(tmpOut);
    throw new Error(`Dual-audio FFmpeg mux failed: ${res.stderr.slice(-300)}`);
  }
  renameWithRetrySync(tmpOut, outPath);
  return { outPath, language };
}
