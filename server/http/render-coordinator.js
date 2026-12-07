import fs from 'node:fs';
import path from 'node:path';
import { getClipById, getJobBundle, updateClipRenderState } from '../db/repositories.js';
import { killProcessTree } from '../infra/process.js';
import { prepareClipSubtitles } from '../pipeline/media.js';
import { ACTIVE_CLIP_RENDERS } from '../pipeline/queue.js';
import { renderAndPromoteClip } from '../pipeline/stages/render-clip.js';

export function createRenderCoordinator({ db, dirs }) {
  const renderingClips = new Map();
  const moreClipsActive = new Set();
  const abortedBatchRenders = new Set();
  const jobRenderChains = new Map();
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
      if (!getClipById(db, clipId)) return;
      const keepOld = (prevStatus === 'rendered' || Boolean(prevPath)) && prevPath && fs.existsSync(prevPath);
      if (keepOld) {
        updateClipRenderState(db, clipId, { render_status: 'rendered', render_path: prevPath, render_url: prevUrl, error_message: errMsg });
      } else {
        updateClipRenderState(db, clipId, { render_status: errMsg ? 'failed' : 'not_rendered', render_path: null, render_url: null, error_message: errMsg || null });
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
    const clip = safeDb(() => getClipById(db, clipId));
    if (!clip) {
      renderingClips.delete(clipId);
      return;
    }
    const prevStatus = snapshot?.render_status ?? clip.render_status;
    const prevPath = snapshot?.render_path ?? clip.render_path;
    const prevUrl = snapshot?.render_url ?? clip.render_url;
    const bundle = safeDb(() => getJobBundle(db, clip.job_id, { includeRuns: false }));
    if (!bundle?.job?.source_path || !fs.existsSync(bundle.job.source_path)) {
      restoreClipState(clip.id, prevStatus, prevPath, prevUrl, 'Original source video missing; cannot render.');
      renderingClips.delete(clipId);
      return;
    }

    const clipsDir = path.join(dirs.jobsDir, clip.job_id, 'clips');
    safeDb(() => prepareClipSubtitles(db, clip.job_id, [clip], bundle.transcript, {
      jobsDir: dirs.jobsDir,
      subtitleStyle: bundle.job.subtitle_style || 'karaoke',
      showHookBanner: bundle.job.show_hook_banner !== false,
    }));

    const state = { jobId: clip.job_id, child: null, queued: false, aborted: false };
    renderingClips.set(clipId, state);
    ACTIVE_CLIP_RENDERS.add(clipId);
    safeDb(() => updateClipRenderState(db, clip.id, { render_status: 'rendering', error_message: null }));

    try {
      const res = await renderAndPromoteClip({
        db,
        job: bundle.job,
        clip: { ...clip, render_path: prevPath },
        clipsDir,
        jobsDir: dirs.jobsDir,
        transcript: bundle.transcript,
        abortCheck: () => disposed || state.aborted || !safeDb(() => getClipById(db, clip.id)),
        logTag: 'coordinator',
        onChild: child => {
          state.child = child;
          if (state.aborted) killProcessTree(child);
        },
      });
      if (res.aborted) {
        if (state.aborted) restoreClipState(clip.id, prevStatus, prevPath, prevUrl, null);
        return;
      }
      safeDb(() => updateClipRenderState(db, clip.id, {
        render_status: 'rendered',
        render_path: res.finalPath,
        render_url: res.publicUrl,
        error_message: null,
      }));
    } catch (err) {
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
      for (const id of ids) {
        const r = getClipById(db, id);
        if (r) prevSnapshot.set(id, { render_status: r.render_status, render_path: r.render_path, render_url: r.render_url });
        renderingClips.set(id, { jobId, child: null, queued: true, aborted: false });
        updateClipRenderState(db, id, { render_status: 'rendering', error_message: null });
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

  const abortJobRenders = jobId => {
    abortedBatchRenders.add(jobId);
    for (const entry of renderingClips.values()) {
      if (entry.jobId === jobId) {
        entry.aborted = true;
        killProcessTree(entry.child);
      }
    }
  };
  const abortAllRenders = () => {
    for (const entry of renderingClips.values()) {
      abortedBatchRenders.add(entry.jobId);
      entry.aborted = true;
      killProcessTree(entry.child);
    }
  };
  const waitForJobRenders = async (jobId, timeoutMs = 5000) => {
    const chain = jobRenderChains.get(jobId);
    if (chain) await Promise.race([chain.catch(() => {}), new Promise(r => setTimeout(r, timeoutMs))]);
  };
  const waitForIdle = async (timeoutMs = 5000) => {
    const chains = [...jobRenderChains.values()];
    if (chains.length) await Promise.race([Promise.allSettled(chains), new Promise(r => setTimeout(r, timeoutMs))]);
  };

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
    dispose: () => { disposed = true; abortAllRenders(); },
  };
}
