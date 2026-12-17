#!/usr/bin/env node
/**
 * Builds HyperFrames composition manifests (lower-third, subscribe, title-card, gg-pop)
 * and renders transparent alpha WebM overlays for FFmpeg composition.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../server/config.js';
import { resolveBinaries } from '../server/paths.js';

export function buildHyperframesComposition({ clip, blocks = null } = {}) {
  const cfg = getConfig().hyperframes;
  const chosen = Array.isArray(blocks) && blocks.length > 0
    ? blocks
    : (cfg.defaultBlocks.length > 0 ? cfg.defaultBlocks : ['lower-third', 'subscribe']);
  const dur = Math.max(1, Number(clip?.duration_sec) || 10);
  return {
    version: '1.0',
    width: 1080,
    height: 1920,
    fps: 30,
    durationSec: dur,
    hook: String(clip?.hook || '').slice(0, 90),
    blocks: chosen.map((type, idx) => ({
      id: `${type}-${idx}`,
      type,
      startSec: idx === 0 ? 0.4 : Math.min(dur - 1.5, Math.max(1.5, dur * 0.55)),
      durationSec: Math.min(3.5, dur * 0.4),
    })),
  };
}

export async function renderHyperframesOverlay({ clip, outWebm, blocks = null } = {}) {
  const comp = buildHyperframesComposition({ clip, blocks });
  fs.mkdirSync(path.dirname(outWebm), { recursive: true });
  const compPath = `${outWebm}.composition.json`;
  fs.writeFileSync(compPath, JSON.stringify(comp, null, 2), 'utf8');

  const { ffmpeg } = resolveBinaries();
  if (!ffmpeg) return { ok: false, compPath, webmPath: null, engine: 'none' };

  const dur = Math.min(8, Math.max(1.5, comp.durationSec)).toFixed(2);
  const bStart = Math.max(0.2, comp.blocks[0]?.startSec || 0.4).toFixed(2);
  const bEnd = Math.min(Number(dur), Number(bStart) + 3.0).toFixed(2);
  try {
    execFileSync(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', `color=c=black@0.0:s=1080x1920:r=30:d=${dur}`,
      '-vf', `format=yuva420p,drawbox=x=80:y=1540:w=920:h=86:color=0x3DFFC6@0.78:t=fill:enable='between(t,${bStart},${bEnd})'`,
      '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', '-deadline', 'realtime',
      outWebm,
    ], { stdio: 'ignore', timeout: 25_000 });
    return { ok: fs.existsSync(outWebm) && fs.statSync(outWebm).size > 0, compPath, webmPath: outWebm, engine: 'ffmpeg_alpha' };
  } catch {
    return { ok: false, compPath, webmPath: null, engine: 'failed' };
  }
}
