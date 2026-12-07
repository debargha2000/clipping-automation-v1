import fs from 'node:fs';
import path from 'node:path';
import { getJobBundle } from '../db/repositories.js';
import { serializeClip } from '../db/serializers.js';
import { killProcessTree, promoteRenderedFile, removeFileDeferred } from '../infra/process.js';
import { renderSingleClip } from '../pipeline/media.js';
import { ACTIVE_CLIP_RENDERS, serializeRenderTask } from '../pipeline/queue.js';
import { buildAssContent, buildClipCaptionCues, buildSrtContent } from '../subtitles.js';

/**
 * Coordinates interactive single-clip and multi-clip background renders + batch discovery locks.
 */
export function createRenderCoordinator({ db, dirs }) {
  const renderingClips = new Map(); // clipId -> { jobId, child, queued, aborted }
  const moreClipsActive = new Set(); // jobId
  const abortedBatchRenders = new Set(); // jobId
  const jobRenderChains = new Map(); // jobId -> Promise chain
  let disposed = false;

  function safeDb(fn, fallback = null) {
    if (disposed || db?.isOpen === false) return fallback;
    try {
      return fn();
    } catch (err) {
      if (err?.message?.includes('database is not open')) return fallback;
      throw err;
    }
  }

  function restoreClipState(clipId, prevStatus, prevPath, prevUrl, errMsg = null) {
    safeDb(() => {
      if (!db.prepare('SELECT id FROM clips WHERE id = ?').get(clipId)) return;
      const keepOld = (prevStatus === 'rendered' || Boolean(prevPath)) && prevPath && fs.existsSync(prevPath);
      if (keepOld) {
        db.prepare('UPDATE clips SET render_status = ?, render_path = ?, render_url = ?, error_message = ? WHERE id = ?')
          .run('rendered', prevPath, prevUrl, errMsg, clipId);
      } else if (errMsg) {
        db.prepare('UPDATE clips SET render_status = ?, render_path = NULL, render_url = NULL, error_message = ? WHERE id = ?')
          .run('failed', errMsg, clipId);
      } else {
        db.prepare('UPDATE clips SET render_status = ?, render_path = NULL, render_url = NULL, error_message = NULL WHERE id = ?')
          .run('not_rendered', clipId);
      }
    });
  }

  async function renderSingleClipTracked(clipId, snapshot = null) {
    const existingEntry = renderingClips.get(clipId);
    if ((existingEntry && !existingEntry.queued) || ACTIVE_CLIP_RENDERS.has(clipId)) return;
    if (disposed || existingEntry?.aborted || (existingEntry && abortedBatchRenders.has(existingEntry.jobId))) {
      if (snapshot) restoreClipState(clipId, snapshot.render_status, snapshot.render_path, snapshot.render_url, null);
      renderingClips.delete(clipId);
      return;
    }
    const row = safeDb(() => db.prepare('SELECT * FROM clips WHERE id = ?').get(clipId));
    if (!row) {
      renderingClips.delete(clipId);
      return;
    }
    const clip = serializeClip(row);
    const prevStatus = snapshot?.render_status ?? clip.render_status;
    const prevPath = snapshot?.render_path ?? clip.render_path;
    const prevUrl = snapshot?.render_url ?? clip.render_url;
    const bundle = safeDb(() => getJobBundle(db, clip.job_id));
    if (!bundle?.job?.source_path || !fs.existsSync(bundle.job.source_path)) {
      restoreClipState(clip.id, prevStatus, prevPath, prevUrl, 'Original source video missing; cannot render.');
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
    const tmpPath = path.join(clipsDir, `${clip.id}.${Date.now()}.tmp.mp4`);
    const sourcePath = bundle.job.source_path;
    const videoWidth = bundle.job.video_width;
    const videoHeight = bundle.job.video_height;
    const reframeMode = bundle.job.reframe_mode || 'blur_fit';

    const state = { jobId: clip.job_id, child: null, queued: false, aborted: false };
    renderingClips.set(clipId, state);
    ACTIVE_CLIP_RENDERS.add(clipId);
    safeDb(() => db.prepare('UPDATE clips SET subtitle_path = ?, render_status = ?, error_message = NULL WHERE id = ?')
      .run(assPath, 'rendering', clip.id));

    try {
      await serializeRenderTask(livePlan => renderSingleClip({
        sourcePath,
        clip,
        outputPath: tmpPath,
        subtitlePath: assPath,
        videoWidth,
        videoHeight,
        reframeMode,
        renderThreads: livePlan?.ffmpegThreadsPerWorker || 0,
        onChild: child => {
          state.child = child;
          if (state.aborted) killProcessTree(child);
        },
      }));
      if (disposed || state.aborted || !safeDb(() => db.prepare('SELECT id FROM clips WHERE id = ?').get(clip.id))) {
        void removeFileDeferred(tmpPath);
        if (state.aborted) restoreClipState(clip.id, prevStatus, prevPath, prevUrl, null);
        return;
      }
      const finalPath = await promoteRenderedFile(tmpPath, outPath, {
        onPromoted: meta => {
          if (meta.attemptsUsed > 1 || meta.strategy !== 'rename') {
            console.info(`[coordinator] Promoted ${clip.id} -> ${path.basename(meta.finalPath)} (${meta.strategy}, attempts=${meta.attemptsUsed}, locks=${meta.lockCodes.join(',')})`);
          }
        },
      });
      const publicUrl = `/media/jobs/${clip.job_id}/clips/${path.basename(finalPath)}?v=${Date.now()}`;
      if (prevPath && path.resolve(prevPath) !== path.resolve(finalPath)) {
        void removeFileDeferred(prevPath);
      }
      safeDb(() => db.prepare('UPDATE clips SET render_status = ?, render_path = ?, render_url = ?, error_message = NULL WHERE id = ?')
        .run('rendered', finalPath, publicUrl, clip.id));
    } catch (err) {
      void removeFileDeferred(tmpPath);
      restoreClipState(clip.id, prevStatus, prevPath, prevUrl, state.aborted ? null : (err?.message || 'Render failed'));
    } finally {
      renderingClips.delete(clipId);
      ACTIVE_CLIP_RENDERS.delete(clipId);
    }
  }

  async function queueBackgroundClipRenders(jobId, clipIds) {
    abortedBatchRenders.delete(jobId);
    const ids = clipIds.filter(id => !renderingClips.has(id));
    if (ids.length === 0) return;
    const prevSnapshot = new Map();
    safeDb(() => {
      const markRendering = db.prepare(`UPDATE clips SET render_status = 'rendering', error_message = NULL WHERE id = ?`);
      for (const id of ids) {
        const r = db.prepare('SELECT render_status, render_path, render_url FROM clips WHERE id = ?').get(id);
        if (r) prevSnapshot.set(id, r);
        renderingClips.set(id, { jobId, child: null, queued: true, aborted: false });
        markRendering.run(id);
      }
    });
    const prevChain = jobRenderChains.get(jobId) || Promise.resolve();
    const run = prevChain.catch(() => {}).then(async () => {
      try {
        for (const id of ids) {
          if (disposed || abortedBatchRenders.has(jobId) || !safeDb(() => db.prepare('SELECT id FROM jobs WHERE id = ?').get(jobId))) {
            break;
          }
          await renderSingleClipTracked(id, prevSnapshot.get(id) || null);
        }
      } finally {
        for (const id of ids) {
          const st = renderingClips.get(id);
          if (st?.queued) {
            renderingClips.delete(id);
            const snap = prevSnapshot.get(id);
            if (snap) restoreClipState(id, snap.render_status, snap.render_path, snap.render_url, null);
          }
        }
        if (abortedBatchRenders.has(jobId)) abortedBatchRenders.delete(jobId);
      }
    });
    jobRenderChains.set(jobId, run);
    await run;
  }

  function abortJobRenders(jobId) {
    abortedBatchRenders.add(jobId);
    for (const entry of renderingClips.values()) {
      if (entry.jobId === jobId) {
        entry.aborted = true;
        killProcessTree(entry.child);
      }
    }
  }

  function abortAllRenders() {
    for (const entry of renderingClips.values()) {
      abortedBatchRenders.add(entry.jobId);
      entry.aborted = true;
      killProcessTree(entry.child);
    }
  }

  async function waitForJobRenders(jobId, timeoutMs = 5000) {
    const chain = jobRenderChains.get(jobId);
    if (!chain) return;
    await Promise.race([chain.catch(() => {}), new Promise(r => setTimeout(r, timeoutMs))]);
  }

  async function waitForIdle(timeoutMs = 5000) {
    const chains = [...jobRenderChains.values()];
    if (!chains.length) return;
    await Promise.race([Promise.allSettled(chains), new Promise(r => setTimeout(r, timeoutMs))]);
  }

  function dispose() {
    disposed = true;
    abortAllRenders();
  }

  return {
    isClipRendering: clipId => renderingClips.has(clipId) || ACTIVE_CLIP_RENDERS.has(clipId),
    isMoreClipsActive: jobId => moreClipsActive.has(jobId),
    addMoreClipsActive: jobId => moreClipsActive.add(jobId),
    deleteMoreClipsActive: jobId => moreClipsActive.delete(jobId),
    queueBackgroundClipRenders,
    abortJobRenders,
    abortAllRenders,
    waitForJobRenders,
    waitForIdle,
    dispose,
  };
}
