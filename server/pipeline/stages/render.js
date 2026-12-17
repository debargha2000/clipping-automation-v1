import fs from 'node:fs';
import path from 'node:path';
import { getJobBundle, updateClipRenderState, updateStage } from '../../db/repositories.js';
import { analyzeDynamicCrop } from '../framing.js';
import { probeMedia, selectClipsToRender } from '../media.js';
import { formatEta } from '../progress.js';
import { runWithConcurrencyPool } from '../queue.js';
import { isReusableRenderedOutput } from '../rendered-output-check.js';
import { computeResourcePlan } from '../resources.js';
import { renderAndPromoteClip } from './render-clip.js';

export async function executeRenderStage({ db, jobId, jobDir, act, registerChild }) {
  const { clips, job: latestJob } = getJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
  if (clips.length === 0) return 'No clips above threshold to render.';

  const clipsDir = path.join(jobDir, 'clips');
  fs.mkdirSync(clipsDir, { recursive: true });

  const toRenderIds = selectClipsToRender(clips, latestJob);
  const targetClips = clips.filter(c => toRenderIds.has(c.id));

  const reusableIds = new Set();
  await runWithConcurrencyPool(
    clips.filter(c => c.render_status === 'rendered' && c.render_path),
    4,
    async clip => {
      const reusable = await isReusableRenderedOutput(clip);
      if (reusable.ok) reusableIds.add(clip.id);
    },
  );

  const pendingClips = targetClips.filter(c => !reusableIds.has(c.id));
  for (const clip of clips) {
    if (!toRenderIds.has(clip.id) && !reusableIds.has(clip.id)) {
      updateClipRenderState(db, clip.id, { render_status: 'not_rendered', render_path: null, render_url: null, error_message: null });
    }
  }
  if (toRenderIds.size === 0) {
    return `Prepared ${clips.length} discovered reels for on-demand 9:16 rendering.`;
  }

  const plan = await computeResourcePlan();
  const sourceMeta = latestJob.source_path ? await probeMedia(latestJob.source_path, { onChild: registerChild }).catch(() => null) : null;
  const reframeMode = latestJob.reframe_mode || 'blur_fit';
  const cropPlans = new Map();
  const landscapeSource = Number(latestJob.video_width) > Number(latestJob.video_height || 0);
  const automaticFraming = landscapeSource && ['dynamic_crop', 'split_screen'].includes(reframeMode);
  const manualFraming = landscapeSource ? pendingClips.filter(clip => clip.framing_x != null) : [];
  const frameTargets = automaticFraming ? pendingClips : manualFraming;
  const needsFraming = frameTargets.length > 0;

  if (needsFraming && pendingClips.length > 0) {
    let framingDone = 0;
    const frameStartAt = Date.now();
    updateStage(db, jobId, 'render', { progress: 5, note: `Analyzing subject framing 0/${frameTargets.length} (${plan.framingWorkers}x CPU workers)…` });
    await runWithConcurrencyPool(frameTargets, plan.framingWorkers, async clip => {
      if (act.cancelled || act.pauseRequested) return;
      const manualX = clip.framing_x == null ? null : Number(clip.framing_x);
      const cp = Number.isFinite(manualX) ? { keyframes: [{ t: 0, x: manualX }], medianX: manualX } : await analyzeDynamicCrop({
          sourcePath: latestJob.source_path,
          startSec: Math.max(0, Number(clip.start_sec)),
          durationSec: Math.max(1, Number(clip.end_sec) - Math.max(0, Number(clip.start_sec))),
          videoWidth: latestJob.video_width,
          videoHeight: latestJob.video_height,
          jobDir,
          clipId: clip.id,
          onChild: registerChild,
        });
      cropPlans.set(clip.id, cp);
      framingDone++;
      const elapsedSec = Math.max(0.2, (Date.now() - frameStartAt) / 1000);
      const etaTxt = framingDone < frameTargets.length ? ` · ETA ${formatEta(((frameTargets.length - framingDone) / framingDone) * elapsedSec)}` : '';
      updateStage(db, jobId, 'render', {
        progress: 5 + Math.round((framingDone / frameTargets.length) * 25),
        note: `Analyzed framing ${framingDone}/${frameTargets.length} clips (${(framingDone / elapsedSec).toFixed(1)} clips/s${etaTxt})…`,
      });
    });
  }
  if (act.cancelled || act.pauseRequested) throw new Error(act.cancelled ? 'Cancelled by user' : 'Paused by user');

  const basePct = needsFraming ? 30 : 8;
  const renderSpan = 98 - basePct;
  const clipRatios = new Map();
  const clipSpeeds = new Map();
  const renderStartAt = Date.now();
  let lastRenderUiAt = 0;
  let completedCount = targetClips.length - pendingClips.length;
  let renderedCount = completedCount;
  for (const c of targetClips) {
    if (reusableIds.has(c.id)) clipRatios.set(c.id, 1);
  }
  const failures = [];
  let firstError = null;
  const encoderTag = plan.hw.hasNvenc
    ? `NVENC/${plan.nvencProfile?.preset || 'p4'}`
    : plan.hw.hasAmf ? 'AMF' : plan.hw.hasQsv ? 'QSV' : 'CPU';

  const emitRenderProgress = (force = false) => {
    const now = Date.now();
    if (!force && now - lastRenderUiAt < 450) return;
    lastRenderUiAt = now;
    const sumRatio = targetClips.reduce((acc, c) => acc + (clipRatios.get(c.id) || 0), 0);
    const totalFrac = Math.max(0, Math.min(1, sumRatio / targetClips.length));
    const pct = basePct + Math.round(totalFrac * renderSpan);
    const elapsedSec = Math.max(0.5, (now - renderStartAt) / 1000);
    const aggSpeed = [...clipSpeeds.values()].filter(v => Number.isFinite(v) && v > 0).reduce((a, b) => a + b, 0);
    const speedTxt = aggSpeed > 0 ? ` @ ${aggSpeed.toFixed(1)}x` : '';
    const etaTxt = totalFrac > 0.04 && totalFrac < 1 ? ` · ETA ${formatEta(((1 - totalFrac) / totalFrac) * elapsedSec)}` : '';
    updateStage(db, jobId, 'render', { progress: pct, note: `Rendering ${completedCount}/${targetClips.length} clips (${plan.renderWorkers}x ${encoderTag}${speedTxt}${etaTxt})…` });
  };

  if (pendingClips.length > 0) {
    emitRenderProgress(true);
    await runWithConcurrencyPool(pendingClips, plan.renderWorkers, async clip => {
      if (act.cancelled || act.pauseRequested) return;
      updateClipRenderState(db, clip.id, { render_status: 'rendering', render_path: null, render_url: null, error_message: null });
      try {
        const res = await renderAndPromoteClip({
          db,
          job: latestJob,
          clip,
          clipsDir,
          cropPlan: cropPlans.get(clip.id) || null,
          sourceMeta,
          onChild: registerChild,
          abortCheck: () => Boolean(act.cancelled || act.pauseRequested),
          logTag: 'render-stage',
          onProgress: ({ ratio, speed }) => {
            clipRatios.set(clip.id, Math.max(0, Math.min(1, ratio)));
            const sNum = parseFloat(String(speed || ''));
            if (Number.isFinite(sNum) && sNum > 0) clipSpeeds.set(clip.id, sNum);
            emitRenderProgress(false);
          },
        });
        if (res.aborted) {
          updateClipRenderState(db, clip.id, { render_status: 'not_rendered', render_path: null, render_url: null, error_message: null });
          return;
        }
        clipRatios.set(clip.id, 1);
        clipSpeeds.delete(clip.id);
        updateClipRenderState(db, clip.id, { render_status: 'rendered', render_path: res.finalPath, render_url: res.publicUrl, error_message: null, render_check: res.renderCheck || null, render_checksum: res.checksum || null });
        renderedCount++;
      } catch (err) {
        if (act.cancelled || act.pauseRequested) {
          updateClipRenderState(db, clip.id, { render_status: 'not_rendered', render_path: null, render_url: null, error_message: null });
          throw err;
        }
        firstError ||= err.message;
        clipRatios.set(clip.id, 1);
        clipSpeeds.delete(clip.id);
        updateClipRenderState(db, clip.id, { render_status: 'failed', render_path: null, render_url: null, error_message: err.message });
        failures.push(clip.id);
      } finally {
        if (!act.cancelled && !act.pauseRequested) {
          completedCount++;
          emitRenderProgress(true);
        }
      }
    });
  }
  if (act.cancelled || act.pauseRequested) throw new Error(act.cancelled ? 'Cancelled by user' : 'Paused by user');

  if (toRenderIds.size > 0 && renderedCount === 0) {
    throw new Error(`All ${toRenderIds.size} clip renders failed. First error: ${firstError || 'see clip cards for details'}`);
  }
  const unrenderedCount = clips.length - toRenderIds.size;
  const onDemandNote = unrenderedCount > 0 ? ` ${unrenderedCount} additional reels ready for on-demand render.` : '';
  const failNote = failures.length ? ` ${failures.length} clip(s) failed to render (see clip cards); the rest are ready.` : '';
  return `Rendered ${renderedCount}/${toRenderIds.size} top 1080x1920 H.264 MP4s.${onDemandNote}${failNote}`;
}
