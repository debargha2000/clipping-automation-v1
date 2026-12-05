import fs from 'node:fs';
import path from 'node:path';
import { getJobBundle } from '../db/repositories.js';
import { serializeClip } from '../db/serializers.js';
import { renameWithRetrySync } from '../infra/process.js';
import { renderSingleClip } from '../pipeline/media.js';
import { serializeRenderTask } from '../pipeline/queue.js';
import { buildAssContent, buildClipCaptionCues, buildSrtContent } from '../subtitles.js';

/**
 * Coordinates interactive single-clip and multi-clip background renders + batch discovery locks.
 */
export function createRenderCoordinator({ db, dirs }) {
  const renderingClips = new Map(); // clipId -> { jobId, child, queued }
  const moreClipsActive = new Set(); // jobId
  const abortedBatchRenders = new Set(); // jobId

  async function renderSingleClipTracked(clipId) {
    const existingEntry = renderingClips.get(clipId);
    if (existingEntry && !existingEntry.queued) return;
    const row = db.prepare('SELECT * FROM clips WHERE id = ?').get(clipId);
    if (!row) {
      renderingClips.delete(clipId);
      return;
    }
    const clip = serializeClip(row);
    const bundle = getJobBundle(db, clip.job_id);
    if (!bundle?.job?.source_path || !fs.existsSync(bundle.job.source_path)) {
      renderingClips.delete(clipId);
      return;
    }

    const jobDir = path.join(dirs.jobsDir, clip.job_id);
    const subsDir = path.join(jobDir, 'subs');
    const clipsDir = path.join(jobDir, 'clips');
    fs.mkdirSync(subsDir, { recursive: true });
    fs.mkdirSync(clipsDir, { recursive: true });

    const cues = buildClipCaptionCues({
      segments: bundle.transcript,
      clipStart: clip.start_sec,
      clipEnd: clip.end_sec,
    });
    const assPath = path.join(subsDir, `${clip.id}.ass`);
    const srtPath = path.join(subsDir, `${clip.id}.srt`);
    fs.writeFileSync(assPath, buildAssContent({
      cues,
      hook: clip.hook,
      clipDuration: clip.duration_sec,
      subtitleStyle: bundle.job.subtitle_style || 'karaoke',
      showHookBanner: bundle.job.show_hook_banner !== false,
    }), 'utf8');
    fs.writeFileSync(srtPath, buildSrtContent({ cues }), 'utf8');

    const outPath = path.join(clipsDir, `${clip.id}.mp4`);
    const tmpPath = path.join(clipsDir, `${clip.id}.tmp.mp4`);
    const publicUrl = `/media/jobs/${clip.job_id}/clips/${clip.id}.mp4?v=${Date.now()}`;
    const prevStatus = clip.render_status;
    const prevPath = clip.render_path;
    const prevUrl = clip.render_url;
    const sourcePath = bundle.job.source_path;
    const videoWidth = bundle.job.video_width;
    const videoHeight = bundle.job.video_height;
    const reframeMode = bundle.job.reframe_mode || 'blur_fit';

    const state = { jobId: clip.job_id, child: null, queued: false };
    renderingClips.set(clipId, state);
    db.prepare('UPDATE clips SET subtitle_path = ?, render_status = ?, error_message = NULL WHERE id = ?')
      .run(assPath, 'rendering', clip.id);

    try {
      await serializeRenderTask(() => renderSingleClip({
        sourcePath,
        clip,
        outputPath: tmpPath,
        subtitlePath: assPath,
        videoWidth,
        videoHeight,
        reframeMode,
        onChild: child => { state.child = child; },
      }));
      if (!db.prepare('SELECT id FROM clips WHERE id = ?').get(clip.id)) {
        try { fs.unlinkSync(tmpPath); } catch {}
        return;
      }
      renameWithRetrySync(tmpPath, outPath);
      db.prepare('UPDATE clips SET render_status = ?, render_path = ?, render_url = ?, error_message = NULL WHERE id = ?')
        .run('rendered', outPath, publicUrl, clip.id);
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch {}
      if (!db.prepare('SELECT id FROM clips WHERE id = ?').get(clip.id)) return;
      const restoreRendered = (prevStatus === 'rendered' || Boolean(prevPath)) && prevPath && fs.existsSync(prevPath);
      db.prepare('UPDATE clips SET render_status = ?, render_path = ?, render_url = ?, error_message = ? WHERE id = ?')
        .run(
          restoreRendered ? 'rendered' : 'failed',
          restoreRendered ? prevPath : null,
          restoreRendered ? prevUrl : null,
          err?.message || 'Render failed',
          clip.id
        );
    } finally {
      renderingClips.delete(clipId);
    }
  }

  async function queueBackgroundClipRenders(jobId, clipIds) {
    abortedBatchRenders.delete(jobId);
    const ids = clipIds.filter(id => !renderingClips.has(id));
    if (ids.length === 0) return;
    const markRendering = db.prepare(`UPDATE clips SET render_status = 'rendering', error_message = NULL WHERE id = ?`);
    for (const id of ids) {
      renderingClips.set(id, { jobId, child: null, queued: true });
      markRendering.run(id);
    }
    try {
      for (const id of ids) {
        if (abortedBatchRenders.has(jobId) || !db.prepare('SELECT id FROM jobs WHERE id = ?').get(jobId)) {
          break;
        }
        await renderSingleClipTracked(id);
      }
    } finally {
      for (const id of ids) {
        if (renderingClips.get(id)?.queued) renderingClips.delete(id);
      }
      if (abortedBatchRenders.has(jobId)) abortedBatchRenders.delete(jobId);
    }
  }

  function abortJobRenders(jobId) {
    abortedBatchRenders.add(jobId);
    for (const [cid, entry] of renderingClips.entries()) {
      if (entry.jobId === jobId) {
        try { entry.child?.kill('SIGKILL'); } catch {}
        renderingClips.delete(cid);
      }
    }
  }

  function abortAllRenders() {
    for (const [cid, entry] of renderingClips.entries()) {
      abortedBatchRenders.add(entry.jobId);
      try { entry.child?.kill('SIGKILL'); } catch {}
      renderingClips.delete(cid);
    }
  }

  return {
    isClipRendering: clipId => renderingClips.has(clipId),
    isMoreClipsActive: jobId => moreClipsActive.has(jobId),
    addMoreClipsActive: jobId => moreClipsActive.add(jobId),
    deleteMoreClipsActive: jobId => moreClipsActive.delete(jobId),
    queueBackgroundClipRenders,
    abortJobRenders,
    abortAllRenders,
  };
}
