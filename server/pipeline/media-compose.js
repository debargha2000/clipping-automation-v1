import path from 'node:path';
import { escapeFfmpegFilterPath } from '../subtitles.js';
import { buildAtempoChain } from './voiceover.js';

function logoOverlayCoords(position) {
  if (position === 'tl') return '44:64';
  if (position === 'bl') return '44:H-h-220';
  if (position === 'br') return 'W-w-44:H-h-220';
  return 'W-w-44:64';
}

export function buildComposeFilterSpec({
  baseVideoChain,
  audioBaseFilter,
  clipDuration,
  escapedAss,
  brandKit = null,
  introMeta = null,
  outroMeta = null,
  overlays = [],
  voiceover = null,
  animatedOverlayPath = null,
} = {}) {
  const hasIntro = Boolean(brandKit?.intro_path && introMeta?.durationSec > 0.2);
  const hasOutro = Boolean(brandKit?.outro_path && outroMeta?.durationSec > 0.2);
  const hasLogo = Boolean(brandKit?.logo_path);
  const hasOverlays = Array.isArray(overlays) && overlays.length > 0;
  const hasVo = Boolean(voiceover?.audio_path);
  const hasAnim = Boolean(animatedOverlayPath);
  const fontsDir = brandKit?.fonts_dir ? `:fontsdir='${escapeFfmpegFilterPath(brandKit.fonts_dir)}'` : '';
  const assFilter = `ass='${escapedAss}'${fontsDir}`;

  if (!hasIntro && !hasOutro && !hasLogo && !hasOverlays && !hasVo && !hasAnim) {
    return null;
  }

  const extraInputs = [];
  const chains = [];
  const chainWithoutTailAss = String(baseVideoChain || '').replace(/,ass='[^']*'$/, '');
  chains.push(`[0:v]${chainWithoutTailAss},fps=30[vbase0]`);
  let curV = 'vbase0';
  let idx = 1;

  for (let i = 0; i < (overlays || []).length; i++) {
    const ov = overlays[i];
    const inIdx = idx++;
    extraInputs.push('-stream_loop', '-1', '-i', path.resolve(ov.local_path));
    const s = Math.max(0, Number(ov.start_sec) || 0).toFixed(2);
    const e = Math.max(Number(ov.start_sec) + 0.3, Number(ov.end_sec) || 1).toFixed(2);
    const op = Math.max(0.1, Math.min(1, Number(ov.opacity) || 1)).toFixed(2);
    const nextV = `vov${i}`;
    if (ov.mode === 'pip') {
      chains.push(`[${inIdx}:v]scale=340:604:force_original_aspect_ratio=increase,crop=340:604,format=rgba,colorchannelmixer=aa=${op}[pip${i}]`);
      chains.push(`[${curV}][pip${i}]overlay=W-w-36:260:enable='between(t,${s},${e})':shortest=0[${nextV}]`);
    } else {
      chains.push(`[${inIdx}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,format=rgba,colorchannelmixer=aa=${op}[cut${i}]`);
      chains.push(`[${curV}][cut${i}]overlay=0:0:enable='between(t,${s},${e})':shortest=0[${nextV}]`);
    }
    curV = nextV;
  }

  if (hasLogo) {
    const logoIdx = idx++;
    extraInputs.push('-i', path.resolve(brandKit.logo_path));
    const op = Math.max(0.1, Math.min(1, Number(brandKit.watermark_opacity) || 0.85)).toFixed(2);
    chains.push(`[${logoIdx}:v]scale=150:-1:flags=lanczos,format=rgba,colorchannelmixer=aa=${op}[logoimg]`);
    chains.push(`[${curV}][logoimg]overlay=${logoOverlayCoords(brandKit.watermark_position)}[vlogo]`);
    curV = 'vlogo';
  }

  if (hasAnim) {
    const animIdx = idx++;
    extraInputs.push('-c:v', 'libvpx-vp9', '-i', path.resolve(animatedOverlayPath));
    chains.push(`[${curV}][${animIdx}:v]overlay=0:0:eof_action=pass[vanim]`);
    curV = 'vanim';
  }

  chains.push(`[${curV}]${assFilter}[vmain]`);
  curV = 'vmain';

  let curA = 'amain';
  const baseA = audioBaseFilter ? `[0:a]${audioBaseFilter},aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo` : '[0:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo';
  if (hasVo) {
    const voIdx = idx++;
    extraInputs.push('-i', path.resolve(voiceover.audio_path));
    const voDur = Math.max(0.3, Number(voiceover.duration_sec) || clipDuration);
    const ratio = voDur / Math.max(0.5, Number(clipDuration) || 1);
    const tempo = buildAtempoChain(ratio);
    const duckVol = Math.pow(10, Math.max(-30, Math.min(-3, Number(voiceover.duck_db) || -14)) / 20).toFixed(3);
    chains.push(`${baseA},volume=${duckVol}[aduck]`);
    chains.push(`[${voIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo${tempo ? `,${tempo}` : ''}[avo]`);
    chains.push('[aduck][avo]amix=inputs=2:duration=first:dropout_transition=0.2[amain]');
  } else {
    chains.push(`${baseA}[amain]`);
  }

  let expectedDurationSec = Number(clipDuration) || 10;
  if (hasIntro || hasOutro) {
    const segTags = [];
    const prepBumper = (bumperPath, meta, tag) => {
      const bIdx = idx++;
      extraInputs.push('-i', path.resolve(bumperPath));
      chains.push(`[${bIdx}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,fps=30,format=yuv420p[vb_${tag}]`);
      if (meta.hasAudio) {
        chains.push(`[${bIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[ab_${tag}]`);
      } else {
        chains.push(`aevalsrc=0:s=44100:c=stereo:d=${Number(meta.durationSec).toFixed(3)}[ab_${tag}]`);
      }
      segTags.push(`[vb_${tag}][ab_${tag}]`);
      expectedDurationSec += Number(meta.durationSec) || 0;
    };
    if (hasIntro) prepBumper(brandKit.intro_path, introMeta, 'in');
    chains.push(`[${curV}]format=yuv420p[vmainf]`);
    segTags.push(`[vmainf][${curA}]`);
    if (hasOutro) prepBumper(brandKit.outro_path, outroMeta, 'out');
    chains.push(`${segTags.join('')}concat=n=${segTags.length}:v=1:a=1[vfinal][afinal]`);
    curV = 'vfinal';
    curA = 'afinal';
  }

  return {
    extraInputs,
    filterComplex: chains.join(';'),
    mapArgs: ['-map', `[${curV}]`, '-map', `[${curA}]`],
    expectedDurationSec,
  };
}
