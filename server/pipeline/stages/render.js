import fs from 'node:fs';
import path from 'node:path';
import { getJobBundle, updateStage } from '../../db/repositories.js';
import { promoteRenderedFile, removeFileDeferred } from '../../infra/process.js';
import { analyzeDynamicCrop } from '../framing.js';
import { renderSingleClip, selectClipsToRender } from '../media.js';
import { formatEta } from '../progress.js';
import { runWithConcurrencyPool, serializeRenderTask } from '../queue.js';
import { computeResourcePlan } from '../resources.js';

export async function executeRenderStage({ db, jobId, jobDir, sourcePath, act, registerChild }) {
  const { clips, job: latestJob } = getJobBundle(db, jobId);
  if (clips.length === 0) return 'No clips above threshold to render.';

  const clipsDir = path.join(jobDir, 'clips');
  fs.mkdirSync(clipsDir, { recursive: true });
  const updClip = db.prepare(`UPDATE clips SET render_status = ?, render_path = ?, render_url = ?, error_message = ? WHERE id = ?`);

  const toRenderIds = selectClipsToRender(clips, latestJob);
  const targetClips = clips.filter(c => toRenderIds.has(c.id));
  const pendingClips = targetClips.filter(c => !(c.render_status === 'rendered' && c.render_path && fs.existsSync(c.render_path)));
  for (const clip of clips) {
    if (!toRenderIds.has(clip.id)) {
      const hasValidRender = clip.render_status === 'rendered' && clip.render_path && fs.existsSync(clip.render_path) && fs.statSync(clip.render_path).size > 0;
      if (!hasValidRender) updClip.run('not_rendered', null, null, null, clip.id);
    }
  }
  if (toRenderIds.size === 0) {
    return `Prepared ${clips.length} discovered reels for on-demand 9:16 rendering.`;
  }

  const plan = await computeResourcePlan();
  const reframeMode = latestJob.reframe_mode || 'blur_fit';
  const cropPlans = new Map();
  const needsFraming = reframeMode === 'dynamic_crop' && Number(latestJob.video_width) > Number(latestJob.video_height || 0);

  if (needsFraming && pendingClips.length > 0) {
    let framingDone = 0;
    const frameStartAt = Date.now();
    updateStage(db, jobId, 'render', {
      progress: 5,
      note: `Analyzing subject framing 0/${pendingClips.length} (${plan.framingWorkers}x CPU workers)…`,
    });
    await runWithConcurrencyPool(pendingClips, plan.framingWorkers, async clip => {
      if (act.cancelled || act.pauseRequested) return;
      const cp = await analyzeDynamicCrop({
        sourcePath,
        startSec: Math.max(0, Number(clip.start_sec)),
        durationSec: Math.max(1, Number(clip.end_sec) - Math.max(0, Number(clip.start_sec))),
        videoWidth: latestJob.video_width,
        videoHeight: latestJob.video_height,
        onChild: registerChild,
      });
      cropPlans.set(clip.id, cp);
      framingDone++;
      const elapsedSec = Math.max(0.2, (Date.now() - frameStartAt) / 1000);
      const etaTxt = framingDone < pendingClips.length ? ` · ETA ${formatEta(((pendingClips.length - framingDone) / framingDone) * elapsedSec)}` : '';
      updateStage(db, jobId, 'render', {
        progress: 5 + Math.round((framingDone / pendingClips.length) * 25),
        note: `Analyzed framing ${framingDone}/${pendingClips.length} clips (${(framingDone / elapsedSec).toFixed(1)} clips/s${etaTxt})…`,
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
    if (c.render_status === 'rendered' && c.render_path && fs.existsSync(c.render_path)) {
      clipRatios.set(c.id, 1);
    }
  }
  const failures = [];
  let firstError = null;
  const encoderTag = plan.hw.hasNvenc ? 'NVENC' : plan.hw.hasAmf ? 'AMF' : 'CPU';

  const emitRenderProgress = (force = false) => {
    const now = Date.now();
    if (!force && now - lastRenderUiAt < 450) return;
    lastRenderUiAt = now;
    const sumRatio = targetClips.reduce((acc, c) => acc + (clipRatios.get(c.id) || 0), 0);
    const totalFrac = Math.max(0, Math.min(1, sumRatio / targetClips.length));
    const pct = basePct + Math.round(totalFrac * renderSpan);
    const elapsedSec = Math.max(0.5, (now - renderStartAt) / 1000);
    const activeSpeeds = [...clipSpeeds.values()].filter(v => Number.isFinite(v) && v > 0);
    const aggSpeed = activeSpeeds.reduce((a, b) => a + b, 0);
    const speedTxt = aggSpeed > 0 ? ` @ ${aggSpeed.toFixed(1)}x` : '';
    const etaTxt = totalFrac > 0.04 && totalFrac < 1
      ? ` · ETA ${formatEta(((1 - totalFrac) / totalFrac) * elapsedSec)}`
      : '';
    updateStage(db, jobId, 'render', {
      progress: pct,
      note: `Rendering ${completedCount}/${targetClips.length} clips (${plan.renderWorkers}x ${encoderTag}${speedTxt}${etaTxt})…`,
    });
  };

  if (pendingClips.length > 0) {
    emitRenderProgress(true);
    await runWithConcurrencyPool(pendingClips, plan.renderWorkers, async clip => {
      if (act.cancelled || act.pauseRequested) return;
      const outPath = path.join(clipsDir, `${clip.id}.mp4`);
      const tmpPath = path.join(clipsDir, `${clip.id}.${Date.now()}.tmp.mp4`);
      const prevPath = clip.render_path;
      updClip.run('rendering', null, null, null, clip.id);
      try {
        await serializeRenderTask(livePlan => renderSingleClip({
          sourcePath,
          clip,
          outputPath: tmpPath,
          subtitlePath: clip.subtitle_path,
          videoWidth: latestJob.video_width,
          videoHeight: latestJob.video_height,
          reframeMode,
          cropPlan: cropPlans.get(clip.id) || null,
          renderThreads: livePlan?.ffmpegThreadsPerWorker || plan.ffmpegThreadsPerWorker,
          onChild: registerChild,
          onProgress: ({ ratio, speed }) => {
            clipRatios.set(clip.id, Math.max(0, Math.min(1, ratio)));
            const sNum = parseFloat(String(speed || ''));
            if (Number.isFinite(sNum) && sNum > 0) clipSpeeds.set(clip.id, sNum);
            emitRenderProgress(false);
          },
        }));
        if (act.cancelled || act.pauseRequested) {
          void removeFileDeferred(tmpPath);
          updClip.run('not_rendered', null, null, null, clip.id);
          return;
        }
        const finalPath = await promoteRenderedFile(tmpPath, outPath, {
          onPromoted: meta => {
            if (meta.attemptsUsed > 1 || meta.strategy !== 'rename') {
              console.info(`[render-stage] Promoted ${clip.id} -> ${path.basename(meta.finalPath)} (${meta.strategy}, attempts=${meta.attemptsUsed}, locks=${meta.lockCodes.join(',')})`);
            }
          },
        });
        const publicUrl = `/media/jobs/${jobId}/clips/${path.basename(finalPath)}?v=${Date.now()}`;
        if (prevPath && path.resolve(prevPath) !== path.resolve(finalPath)) {
          void removeFileDeferred(prevPath);
        }
        clipRatios.set(clip.id, 1);
        clipSpeeds.delete(clip.id);
        updClip.run('rendered', finalPath, publicUrl, null, clip.id);
        renderedCount++;
      } catch (err) {
        void removeFileDeferred(tmpPath);
        if (act.cancelled || act.pauseRequested) {
          updClip.run('not_rendered', null, null, null, clip.id);
          throw err;
        }
        firstError ||= err.message;
        clipRatios.set(clip.id, 1);
        clipSpeeds.delete(clip.id);
        updClip.run('failed', null, null, err.message, clip.id);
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
