import fs from 'node:fs';
import path from 'node:path';
import { getJobBundle, recordHermesRun, replaceClips, updateJob, updateStage } from '../../db/repositories.js';
import { serializeFeedback } from '../../db/serializers.js';
import { selectClipsWithHermes } from '../../hermes/cli.js';
import { ensureDataDirs } from '../../paths.js';
import { prepareClipSubtitles, renderSingleClip, selectClipsToRender } from '../media.js';
import { serializeRenderTask, setPipelineExecutor } from '../queue.js';
import { executeIngestStage } from './ingest.js';
import { resolveMultimodalSignalsForJob } from './signal-cache.js';
import { executeTranscribeStage } from './transcribe.js';

export async function runJobPipeline(db, jobId, { fromStage = null, active = null } = {}) {
  const act = active || { child: null, cancelled: false };
  const registerChild = (child) => { act.child = child; };
  const { jobsDir } = ensureDataDirs();
  const jobDir = path.join(jobsDir, jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const bundle = getJobBundle(db, jobId);
  if (!bundle) return;
  const { stages } = bundle;

  const stageOrder = ['ingest', 'transcribe', 'score', 'cut', 'edit', 'render', 'package'];
  const startIdx = fromStage && stageOrder.includes(fromStage) ? stageOrder.indexOf(fromStage) : 0;

  for (let i = startIdx; i < stageOrder.length; i++) {
    updateStage(db, jobId, stageOrder[i], { status: 'queued', error: null, started_at: null, finished_at: null });
  }
  updateJob(db, jobId, { status: 'processing', current_stage: stageOrder[startIdx], error_message: null });

  const runStage = async (key, fn) => {
    const idx = stageOrder.indexOf(key);
    const existingStage = stages.find(s => s.key === key);
    if (idx < startIdx) {
      if (existingStage?.status === 'done') return;
      throw new Error(`Cannot skip prerequisite stage "${key}" (status: ${existingStage?.status || 'unknown'}). Retry from "${key}" instead.`);
    }
    updateJob(db, jobId, { current_stage: key });
    updateStage(db, jobId, key, { status: 'running', error: null, started_at: new Date().toISOString(), finished_at: null });
    try {
      const note = await fn();
      updateStage(db, jobId, key, {
        status: 'done',
        note: note || existingStage?.note || '',
        finished_at: new Date().toISOString(),
      });
    } catch (err) {
      const cancelled = Boolean(act.cancelled);
      const msg = cancelled ? 'Cancelled by user' : (err?.message || String(err));
      updateStage(db, jobId, key, { status: 'failed', error: msg, note: msg, finished_at: new Date().toISOString() });
      updateJob(db, jobId, {
        status: cancelled ? 'cancelled' : 'failed',
        current_stage: key,
        error_message: cancelled ? 'Cancelled by user.' : `${key} failed: ${msg}`,
      });
      throw err;
    }
  };

  try {
    await runStage('ingest', () => executeIngestStage({ db, jobId, jobsDir, jobDir, fromStage, registerChild }));

    const currentJob = getJobBundle(db, jobId).job;
    const sourcePath = currentJob.source_path;
    const wavPath = path.join(jobDir, 'audio.wav');
    const transcriptJsonPath = path.join(jobDir, 'transcript.json');
    let audioPeaks = [];

    await runStage('transcribe', async () => {
      const out = await executeTranscribeStage({
        db, jobId, jobsDir, jobDir, sourcePath, wavPath, transcriptJsonPath, fromStage, registerChild,
      });
      audioPeaks = out.audioPeaks;
      return out.note;
    });

    const afterTranscribe = getJobBundle(db, jobId);
    const segments = afterTranscribe.transcript;

    await runStage('score', async () => {
      const memory = db.prepare('SELECT * FROM hermes_memory').all();
      const recentFeedback = db.prepare('SELECT * FROM feedback ORDER BY created_at DESC LIMIT 20').all().map(serializeFeedback);
      const resolved = await resolveMultimodalSignalsForJob({
        job: afterTranscribe.job,
        jobDir,
        segments,
        onChild: registerChild,
      });
      if (audioPeaks.length === 0) audioPeaks = resolved.audioPeaks;
      const profile = resolved.multimodalProfile;

      const scoringResult = await selectClipsWithHermes({
        job: afterTranscribe.job,
        segments,
        durationSec: afterTranscribe.job.duration_sec,
        memory,
        recentFeedback,
        audioPeaks,
        multimodalProfile: profile,
        onChild: registerChild,
        onProgress: info => {
          updateStage(db, jobId, 'score', {
            note: `Scanning chapter ${info.chapter}/${info.totalChapters} (${profile.hotspots.length} multimodal hotspots · ${info.collectedCount} kept)…`,
          });
        },
      });
      recordHermesRun(db, {
        jobId,
        mode: scoringResult.mode,
        model: scoringResult.model,
        promptSummary: scoringResult.promptSummary,
        rawResponse: scoringResult.rawResponse,
        durationMs: scoringResult.durationMs,
        error: scoringResult.error,
      });
      replaceClips(db, jobId, scoringResult.clips);
      return scoringResult.mode === 'hermes_cli'
        ? `Hermes CLI (${scoringResult.model}) selected ${scoringResult.clips.length} peak clip(s) from ${profile.hotspots.length} hotspots in ${(scoringResult.durationMs / 1000).toFixed(1)}s.`
        : `Heuristic multimodal scorer picked ${scoringResult.clips.length} peak clip(s) (${scoringResult.error || 'Hermes CLI unavailable'}).`;
    });

    await runStage('cut', async () => {
      const { clips, job: latestJob } = getJobBundle(db, jobId);
      if (clips.length === 0) return 'No clips exceeded quality threshold (0 cut windows).';
      const dur = Number(latestJob.duration_sec || 0);
      for (const c of clips) {
        if (!Number.isFinite(Number(c.start_sec)) || !Number.isFinite(Number(c.end_sec)) ||
            c.start_sec < 0 || c.end_sec > dur + 0.25 || c.end_sec <= c.start_sec) {
          throw new Error(`Invalid cut window [${c.start_sec}, ${c.end_sec}] for source duration ${dur}`);
        }
      }
      return `Verified ${clips.length} distinct cut intervals inside [0, ${dur.toFixed(1)}s].`;
    });

    await runStage('edit', async () => {
      const { clips, transcript, job: latestJob } = getJobBundle(db, jobId);
      if (clips.length === 0) return 'Skipped captions (0 clips above threshold).';
      const count = prepareClipSubtitles(db, jobId, clips, transcript, {
        subtitleStyle: latestJob.subtitle_style || 'karaoke',
        showHookBanner: latestJob.show_hook_banner !== false,
      });
      return `Generated ASS & SRT synchronized captions for ${count} clips (${latestJob.subtitle_style || 'karaoke'}).`;
    });

    await runStage('render', async () => {
      const { clips, job: latestJob } = getJobBundle(db, jobId);
      if (clips.length === 0) return 'No clips above threshold to render.';
      const clipsDir = path.join(jobDir, 'clips');
      fs.mkdirSync(clipsDir, { recursive: true });
      const updClip = db.prepare(`UPDATE clips SET render_status = ?, render_path = ?, render_url = ?, error_message = ? WHERE id = ?`);

      const toRenderIds = selectClipsToRender(clips, latestJob);
      let renderedCount = 0;
      const failures = [];
      for (const clip of clips) {
        if (!toRenderIds.has(clip.id)) {
          updClip.run('not_rendered', null, null, null, clip.id);
          continue;
        }
        const outPath = path.join(clipsDir, `${clip.id}.mp4`);
        const publicUrl = `/media/jobs/${jobId}/clips/${clip.id}.mp4?v=${Date.now()}`;
        updClip.run('rendering', null, null, null, clip.id);
        try {
          await serializeRenderTask(() => renderSingleClip({
            sourcePath,
            clip,
            outputPath: outPath,
            subtitlePath: clip.subtitle_path,
            videoWidth: latestJob.video_width,
            videoHeight: latestJob.video_height,
            reframeMode: latestJob.reframe_mode || 'blur_fit',
            onChild: registerChild,
          }));
          updClip.run('rendered', outPath, publicUrl, null, clip.id);
          renderedCount++;
        } catch (err) {
          if (act.cancelled) throw err;
          updClip.run('failed', null, null, err.message, clip.id);
          failures.push(clip.id);
        }
      }
      if (toRenderIds.size === 0) return `Prepared ${clips.length} discovered reels for on-demand 9:16 rendering.`;
      if (toRenderIds.size > 0 && renderedCount === 0) {
        throw new Error(`All ${toRenderIds.size} clip renders failed. First error: see clip cards for details.`);
      }
      const unrenderedCount = clips.length - toRenderIds.size;
      const onDemandNote = unrenderedCount > 0 ? ` ${unrenderedCount} additional reels ready for on-demand render.` : '';
      const failNote = failures.length ? ` ${failures.length} clip(s) failed to render (see clip cards); the rest are ready.` : '';
      return `Rendered ${renderedCount}/${toRenderIds.size} top 1080x1920 H.264 MP4s.${onDemandNote}${failNote}`;
    });

    await runStage('package', async () => {
      const { clips, job: latestJob } = getJobBundle(db, jobId);
      const ready = clips.filter(c => c.render_status === 'rendered').length;
      const onDemand = clips.filter(c => c.render_status === 'not_rendered').length;
      updateJob(db, jobId, { status: 'done', current_stage: 'package', clips_generated: clips.length, error_message: null });
      if (clips.length === 0) {
        return `No strong peaks met score >= ${latestJob.min_score ?? 55}. Lower min score or generate a fixed batch.`;
      }
      return `Packaged ${clips.length} peak reels (${ready} rendered MP4s${onDemand ? `, ${onDemand} ready on-demand` : ''}).`;
    });
  } catch {
    // Stage & job failure status persisted inside runStage.
  }
}

setPipelineExecutor(runJobPipeline);
