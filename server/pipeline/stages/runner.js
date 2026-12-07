import fs from 'node:fs';
import path from 'node:path';
import { getJobBundle, recordHermesRun, replaceClips, updateJob, updateStage } from '../../db/repositories.js';
import { serializeFeedback } from '../../db/serializers.js';
import { selectClipsWithHermes } from '../../hermes/cli.js';
import { ensureDataDirs } from '../../paths.js';
import { prepareClipSubtitles } from '../media.js';
import { formatEta } from '../progress.js';
import { killProcessTree } from '../../infra/process.js';
import { setPipelineExecutor } from '../queue.js';
import { executeIngestStage } from './ingest.js';
import { executeRenderStage } from './render.js';
import { resolveMultimodalSignalsForJob } from './signal-cache.js';
import { executeTranscribeStage } from './transcribe.js';

export async function runJobPipeline(db, jobId, { fromStage = null, resume = false, active = null } = {}) {
  const act = active || { child: null, children: new Set(), cancelled: false, pauseRequested: false };
  const checkAbort = () => {
    if (act.cancelled) throw new Error('Cancelled by user');
    if (act.pauseRequested) throw new Error('Paused by user');
  };
  const registerChild = child => {
    act.child = child;
    if (!child) return;
    if (act.cancelled || act.pauseRequested) {
      killProcessTree(child);
      return;
    }
    act.children?.add(child);
    child.once?.('close', () => act.children?.delete(child));
  };
  const { jobsDir } = ensureDataDirs();
  const jobDir = path.join(jobsDir, jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const bundle = getJobBundle(db, jobId);
  if (!bundle) return;
  const { stages } = bundle;

  const stageOrder = ['ingest', 'transcribe', 'score', 'cut', 'edit', 'render', 'package'];
  const startIdx = fromStage && stageOrder.includes(fromStage) ? stageOrder.indexOf(fromStage) : 0;

  for (let i = startIdx; i < stageOrder.length; i++) {
    const k = stageOrder[i];
    const st = stages.find(s => s.key === k);
    if (resume && st?.status === 'done') continue;
    if (resume && i === startIdx && (st?.status === 'paused' || st?.status === 'running')) {
      updateStage(db, jobId, k, { status: 'queued', error: null, finished_at: null });
      continue;
    }
    updateStage(db, jobId, k, { status: 'queued', progress: 0, error: null, started_at: null, finished_at: null });
  }
  updateJob(db, jobId, { status: 'processing', current_stage: stageOrder[startIdx], error_message: null });

  const runStage = async (key, fn) => {
    checkAbort();
    const idx = stageOrder.indexOf(key);
    const existingStage = stages.find(s => s.key === key);
    if (idx < startIdx) {
      if (existingStage?.status === 'done') return;
      throw new Error(`Cannot skip prerequisite stage "${key}" (status: ${existingStage?.status || 'unknown'}). Retry from "${key}" instead.`);
    }
    if (resume && existingStage?.status === 'done') return;
    updateJob(db, jobId, { current_stage: key });
    const keepProgress = resume && existingStage && (existingStage.status === 'paused' || existingStage.status === 'running') && Number(existingStage.progress || 0) > 2;
    updateStage(db, jobId, key, {
      status: 'running',
      progress: keepProgress ? Number(existingStage.progress) : 2,
      error: null,
      started_at: keepProgress && existingStage.started_at ? existingStage.started_at : new Date().toISOString(),
      finished_at: null,
    });
    try {
      const note = await fn();
      checkAbort();
      updateStage(db, jobId, key, {
        status: 'done',
        progress: 100,
        note: note || existingStage?.note || '',
        finished_at: new Date().toISOString(),
      });
    } catch (err) {
      const paused = Boolean(act.pauseRequested) && !act.cancelled;
      const cancelled = Boolean(act.cancelled);
      if (paused) {
        const latestStage = getJobBundle(db, jobId)?.stages?.find(s => s.key === key);
        const rawNote = String(latestStage?.note || existingStage?.note || '').replace(/\s*\(paused\)\s*$/i, '');
        updateStage(db, jobId, key, {
          status: 'paused',
          error: null,
          note: rawNote ? `${rawNote} (paused)` : 'Paused by user — click Play to resume.',
          finished_at: new Date().toISOString(),
        });
        updateJob(db, jobId, { status: 'paused', current_stage: key, error_message: null });
        throw err;
      }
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
    await runStage('ingest', () => executeIngestStage({
      db, jobId, jobsDir, jobDir, fromStage, resume, act, registerChild,
      onProgress: info => updateStage(db, jobId, 'ingest', info),
    }));

    const currentJob = getJobBundle(db, jobId).job;
    const sourcePath = currentJob.source_path;
    const wavPath = path.join(jobDir, 'audio.wav');
    const transcriptJsonPath = path.join(jobDir, 'transcript.json');
    let audioPeaks = [];

    await runStage('transcribe', async () => {
      const out = await executeTranscribeStage({
        db, jobId, jobsDir, jobDir, sourcePath, wavPath, transcriptJsonPath, fromStage, resume, act, registerChild,
      });
      audioPeaks = out.audioPeaks;
      return out.note;
    });

    const afterTranscribe = getJobBundle(db, jobId);
    const segments = afterTranscribe.transcript;

    await runStage('score', async () => {
      updateStage(db, jobId, 'score', { progress: 6, note: 'Computing multimodal excitement curve & hotspots…' });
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
      const scoreStartAt = Date.now();
      let latestScoreInfo = { phase: 'preflight', chapter: 1, completed: 0, totalChapters: 1, collectedCount: 0, critique: false };
      const emitScoreNote = () => {
        const elapsedSec = Math.max(1, (Date.now() - scoreStartAt) / 1000);
        const comp = Number(latestScoreInfo.completed || 0);
        const totalCh = Math.max(1, Number(latestScoreInfo.totalChapters || 1));
        const pct = latestScoreInfo.critique ? 94 : latestScoreInfo.phase === 'preflight' ? 10 : 14 + Math.round((comp / totalCh) * 78);
        const etaTxt = !latestScoreInfo.critique && comp > 0 && comp < totalCh
          ? ` · ETA ${formatEta(((totalCh - comp) / comp) * elapsedSec)}`
          : '';
        const modelTag = latestScoreInfo.attemptModel ? ` [${latestScoreInfo.attemptModel}]` : '';
        const note = latestScoreInfo.critique
          ? `Running 2nd-pass critique on ${latestScoreInfo.collectedCount} candidate(s) · elapsed ${formatEta(elapsedSec)}…`
          : latestScoreInfo.phase === 'preflight'
            ? `Preflighting Hermes model${modelTag} · elapsed ${formatEta(elapsedSec)}…`
            : `Scoring chapter ${latestScoreInfo.chapter}/${totalCh}${modelTag} (${comp}/${totalCh} done · ${latestScoreInfo.collectedCount} kept · elapsed ${formatEta(elapsedSec)}${etaTxt})…`;
        updateStage(db, jobId, 'score', { progress: pct, note });
      };
      emitScoreNote();
      const scoreTimer = setInterval(emitScoreNote, 2000);

      let scoringResult;
      try {
        scoringResult = await selectClipsWithHermes({
          job: afterTranscribe.job,
          segments,
          durationSec: afterTranscribe.job.duration_sec,
          memory,
          recentFeedback,
          audioPeaks,
          multimodalProfile: profile,
          checkpointPath: resume ? path.join(jobDir, 'score_checkpoints.json') : null,
          shouldAbort: () => Boolean(act.pauseRequested || act.cancelled),
          onChild: registerChild,
          onProgress: info => {
            latestScoreInfo = info;
            emitScoreNote();
          },
        });
      } finally {
        clearInterval(scoreTimer);
      }
      checkAbort();
      const scoreCkpt = path.join(jobDir, 'score_checkpoints.json');
      try { if (fs.existsSync(scoreCkpt)) fs.unlinkSync(scoreCkpt); } catch {}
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
        ? `Hermes CLI (${scoringResult.model}) selected ${scoringResult.clips.length} peak clip(s) from ${profile.hotspots.length} hotspots in ${(scoringResult.durationMs / 1000).toFixed(1)}s.${scoringResult.error ? ` (${scoringResult.error})` : ''}`
        : `Heuristic multimodal scorer picked ${scoringResult.clips.length} peak clip(s) (${scoringResult.error || 'Hermes CLI unavailable'}).`;
    });

    await runStage('cut', async () => {
      const { clips, job: latestJob } = getJobBundle(db, jobId);
      if (clips.length === 0) return 'No clips exceeded quality threshold (0 cut windows).';
      updateStage(db, jobId, 'cut', { progress: 45, note: `Validating ${clips.length} cut windows…` });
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
      updateStage(db, jobId, 'edit', { progress: 35, note: `Building ASS & SRT subtitles for ${clips.length} clips…` });
      const count = prepareClipSubtitles(db, jobId, clips, transcript, {
        subtitleStyle: latestJob.subtitle_style || 'karaoke',
        showHookBanner: latestJob.show_hook_banner !== false,
      });
      return `Generated ASS & SRT synchronized captions for ${count} clips (${latestJob.subtitle_style || 'karaoke'}).`;
    });

    await runStage('render', () => executeRenderStage({ db, jobId, jobDir, sourcePath, act, registerChild }));

    await runStage('package', async () => {
      updateStage(db, jobId, 'package', { progress: 50, note: 'Finalizing clip manifest & ZIP package…' });
      const { clips, job: latestJob } = getJobBundle(db, jobId);
      const ready = clips.filter(c => c.render_status === 'rendered').length;
      const onDemand = clips.filter(c => c.render_status === 'not_rendered').length;
      updateJob(db, jobId, { status: 'done', current_stage: 'package', clips_generated: clips.length, progress_pct: 100, error_message: null });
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
