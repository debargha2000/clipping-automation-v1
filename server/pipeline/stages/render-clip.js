import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../../config.js';
import { emitDomainEvent } from '../../infra/events.js';
import { runPluginHook } from '../../plugins/manager.js';
import { renderHyperframesOverlay } from '../../../scripts/render-hyperframes.mjs';
import { getJobBundle } from '../../db/repositories.js';
import { computeFileSha256 } from '../../infra/fs-cache.js';
import { promoteRenderedFile, removeFileDeferred } from '../../infra/process.js';
import { getDataDirs } from '../../paths.js';
import { resolveActiveBrandKit } from '../brand-kits.js';
import { listClipOverlays } from '../broll.js';
import { prepareClipSubtitles, probeMedia, renderSingleClip } from '../media.js';
import { buildRenderCheckReport } from '../rendered-output-check.js';
import { serializeRenderTask } from '../queue.js';
import { getActiveVoiceoverForClip } from '../voiceover.js';

export function resolveClipFraming(job, clip, cropPlan) {
  const value = clip?.framing_x == null ? null : Number(clip.framing_x);
  if (value == null || !Number.isFinite(value)) {
    return { reframeMode: job.reframe_mode || 'blur_fit', cropPlan };
  }
  const x = Math.max(0, Math.min(1, value));
  return { reframeMode: 'dynamic_crop', cropPlan: { keyframes: [{ t: 0, x }], medianX: x } };
}

/**
 * Shared pipeline helper that ensures subtitles exist, encodes to a temp file,
 * promotes atomically/safely into final clip storage, and cleans superseded artifacts.
 */
export async function renderAndPromoteClip({
  db,
  job,
  clip,
  clipsDir,
  jobsDir = null,
  transcript = null,
  cropPlan = null,
  sourceMeta = null,
  onChild = null,
  onProgress = null,
  abortCheck = null,
  logTag = 'render',
}) {
  const brandKit = job.brand_kit_id ? resolveActiveBrandKit(db, job.brand_kit_id) : null;
  const segments = transcript || getJobBundle(db, job.id, { includeClips: false, includeRuns: false })?.transcript || [];
  const baseFraming = resolveClipFraming(job, clip, cropPlan);
  const effReframeMode = (clip?.framing_x == null && sourceMeta?.isVerticalLive && baseFraming.reframeMode !== 'passthrough')
    ? 'passthrough'
    : baseFraming.reframeMode;
  if (!clip.subtitle_path || !fs.existsSync(clip.subtitle_path)) {
    prepareClipSubtitles(db, job.id, [clip], segments, {
      jobsDir,
      subtitleStyle: job.subtitle_style || 'karaoke',
      showHookBanner: job.show_hook_banner !== false,
      brandKit,
      safeAreaMarginV: effReframeMode === 'passthrough' ? 350 : null,
    });
  }
  const cS = Number(clip.start_sec) || 0;
  const cE = Number(clip.end_sec) || 0;
  const overlappingSegs = segments.filter(s => Number(s.end_sec) > cS && Number(s.start_sec) < cE);
  const diarizedSpeakerCount = new Set(overlappingSegs.map(s => s.speaker).filter(Boolean)).size;

  const jobDir = path.join(jobsDir || getDataDirs().jobsDir, job.id);
  let animatedOverlayPath = null;
  if (getConfig().hyperframes.enabled || (clip.subtitle_style || job.subtitle_style) === 'animated') {
    const hfOut = path.join(jobDir, 'subs', `${clip.id}.hyperframes.webm`);
    const hfRes = await renderHyperframesOverlay({ clip, outWebm: hfOut }).catch(() => null);
    if (hfRes?.ok && hfRes.webmPath) animatedOverlayPath = hfRes.webmPath;
  }
  const introMeta = brandKit?.intro_path ? await probeMedia(brandKit.intro_path, { onChild }).catch(() => null) : null;
  const outroMeta = brandKit?.outro_path ? await probeMedia(brandKit.outro_path, { onChild }).catch(() => null) : null;
  const overlays = listClipOverlays(db, clip.id);
  const voiceover = getActiveVoiceoverForClip(db, clip.id);

  fs.mkdirSync(clipsDir, { recursive: true });
  const outPath = path.join(clipsDir, `${clip.id}.mp4`);
  const tmpPath = path.join(clipsDir, `${clip.id}.${Date.now()}.tmp.mp4`);
  const prevPath = clip.render_path;
  const framing = { ...baseFraming, reframeMode: effReframeMode };

  try {
    const rendered = await renderSingleClip({
      sourcePath: job.source_path,
      clip: { ...clip, diarizedSegments: overlappingSegs },
      outputPath: tmpPath,
      subtitlePath: clip.subtitle_path,
      videoWidth: job.video_width,
      videoHeight: job.video_height,
      reframeMode: framing.reframeMode,
      cropPlan: framing.cropPlan,
      sourceMeta,
      jobDir,
      brandKit,
      introMeta,
      outroMeta,
      overlays,
      voiceover,
      animatedOverlayPath,
      diarizedSpeakerCount,
      acquireEncodeSlot: serializeRenderTask,
      onChild,
      onProgress,
    });
    if (abortCheck?.()) {
      void removeFileDeferred(tmpPath);
      return { aborted: true };
    }
    // renderSingleClip already verified the temp file (probe + sync + media QA).
    // Hash it, promote, and prove the promoted bytes are identical instead of repeating full QA.
    const expectedChecksum = await computeFileSha256(tmpPath);
    const finalPath = await promoteRenderedFile(tmpPath, outPath, {
      onPromoted: meta => {
        if (meta.attemptsUsed > 1 || meta.strategy !== 'rename') {
          console.info(`[${logTag}] Promoted ${clip.id} -> ${path.basename(meta.finalPath)} (${meta.strategy}, attempts=${meta.attemptsUsed}, locks=${meta.lockCodes.join(',')})`);
        }
      },
    });
    const checksum = await computeFileSha256(finalPath);
    if (checksum !== expectedChecksum) {
      throw new Error('Rendered output checksum mismatch after promotion; refusing to mark clip rendered.');
    }
    const verification = rendered?.verification;
    if (!verification) throw new Error('Rendered output verification report missing from render result.');
    const renderCheck = buildRenderCheckReport(verification, {
      checksum,
      bytes: fs.statSync(finalPath).size,
      encoderUsed: rendered?.encoderUsed || null,
      fallbackWarnings: rendered?.fallbackWarnings || [],
    });

    if (prevPath && path.resolve(prevPath) !== path.resolve(finalPath)) {
      void removeFileDeferred(prevPath);
    }
    const publicUrl = `/media/jobs/${job.id}/clips/${path.basename(finalPath)}?v=${Date.now()}`;
    await runPluginHook('post_render', { jobId: job.id, clipId: clip.id, finalPath, renderCheck, checksum });
    emitDomainEvent('clip:rendered', { job_id: job.id, clip_id: clip.id, path: finalPath, url: publicUrl, checksum });
    return { aborted: false, finalPath, publicUrl, renderCheck, checksum };
  } catch (err) {
    void removeFileDeferred(tmpPath);
    throw err;
  }
}
