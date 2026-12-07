import fs from 'node:fs';
import path from 'node:path';
import { getJobBundle } from '../../db/repositories.js';
import { promoteRenderedFile, removeFileDeferred } from '../../infra/process.js';
import { prepareClipSubtitles, renderSingleClip } from '../media.js';
import { serializeRenderTask } from '../queue.js';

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
  onChild = null,
  onProgress = null,
  abortCheck = null,
  logTag = 'render',
}) {
  if (!clip.subtitle_path || !fs.existsSync(clip.subtitle_path)) {
    const segments = transcript || getJobBundle(db, job.id, { includeClips: false, includeRuns: false })?.transcript || [];
    prepareClipSubtitles(db, job.id, [clip], segments, {
      jobsDir,
      subtitleStyle: job.subtitle_style || 'karaoke',
      showHookBanner: job.show_hook_banner !== false,
    });
  }

  fs.mkdirSync(clipsDir, { recursive: true });
  const outPath = path.join(clipsDir, `${clip.id}.mp4`);
  const tmpPath = path.join(clipsDir, `${clip.id}.${Date.now()}.tmp.mp4`);
  const prevPath = clip.render_path;

  try {
    await serializeRenderTask(livePlan => renderSingleClip({
      sourcePath: job.source_path,
      clip,
      outputPath: tmpPath,
      subtitlePath: clip.subtitle_path,
      videoWidth: job.video_width,
      videoHeight: job.video_height,
      reframeMode: job.reframe_mode || 'blur_fit',
      cropPlan,
      renderThreads: livePlan?.ffmpegThreadsPerWorker || 0,
      onChild,
      onProgress,
    }));
    if (abortCheck?.()) {
      void removeFileDeferred(tmpPath);
      return { aborted: true };
    }
    const finalPath = await promoteRenderedFile(tmpPath, outPath, {
      onPromoted: meta => {
        if (meta.attemptsUsed > 1 || meta.strategy !== 'rename') {
          console.info(`[${logTag}] Promoted ${clip.id} -> ${path.basename(meta.finalPath)} (${meta.strategy}, attempts=${meta.attemptsUsed}, locks=${meta.lockCodes.join(',')})`);
        }
      },
    });
    if (prevPath && path.resolve(prevPath) !== path.resolve(finalPath)) {
      void removeFileDeferred(prevPath);
    }
    const publicUrl = `/media/jobs/${job.id}/clips/${path.basename(finalPath)}?v=${Date.now()}`;
    return { aborted: false, finalPath, publicUrl };
  } catch (err) {
    void removeFileDeferred(tmpPath);
    throw err;
  }
}
