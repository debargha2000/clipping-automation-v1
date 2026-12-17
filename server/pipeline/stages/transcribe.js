import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../../config.js';
import { findReusableSourceJob, getJobBundle, replaceTranscript, updateJob, updateStage } from '../../db/repositories.js';
import { killProcessTree, readJsonSafe, removeFileSafeSync, renameWithRetrySync, runProcess } from '../../infra/process.js';
import { PROJECT_ROOT, resolveBinaries } from '../../paths.js';
import { detectAudioPeaks, probeWhisperRuntime } from '../media.js';
import { diarizeTranscriptSegments } from '../diarize.js';
import { createFfmpegProgressParser, formatEta } from '../progress.js';
import { computeResourcePlan } from '../resources.js';
import { buildMultimodalProfile, detectVisualActivity, sampleVisualActivityWindows } from '../signals.js';
import { copyCachedJobArtifacts, loadSavedSignals, peaksFromAudioTimeline, persistSignalsJson } from './signal-cache.js';
import { commitTranscriptPayload } from '../transcript-commit.js';
import { runParallelWhisper } from './whisper-pool.js';

export async function executeTranscribeStage({
  db,
  jobId,
  jobsDir,
  jobDir,
  sourcePath,
  wavPath,
  transcriptJsonPath,
  fromStage,
  resume = false,
  act = null,
  registerChild,
}) {
  const cfg = getConfig();
  const currentJob = getJobBundle(db, jobId, { includeTranscript: false, includeRuns: false }).job;
  if (fromStage !== 'transcribe' && !resume && currentJob.source_key) {
    const reusable = findReusableSourceJob(db, currentJob.source_key, jobId, {
      whisperModel: cfg.whisper.model,
      whisperBeamSize: cfg.whisper.beamSize,
      vocabularyPrompt: currentJob.vocabulary_prompt,
      sourceLanguage: currentJob.source_language,
      expectedDurationSec: currentJob.duration_sec,
    });
    if (reusable && reusable.seg_count > 0) {
      const cachedSegments = getJobBundle(db, reusable.id, { includeRuns: false })?.transcript || [];
      if (cachedSegments.length > 0) {
        replaceTranscript(db, jobId, cachedSegments);
        updateJob(db, jobId, { whisper_model: cfg.whisper.model, whisper_beam_size: cfg.whisper.beamSize });
        copyCachedJobArtifacts(path.join(jobsDir, reusable.id), jobDir, ['audio_peaks.json', 'signals.json', 'source_signals.json']);
        const saved = loadSavedSignals(jobDir);
        return {
          audioPeaks: saved.audioPeaks,
          note: `Reused cached transcript (${cachedSegments.length} segments, ${cfg.whisper.model}) from job ${reusable.id.slice(0, 8)}.`,
        };
      }
    }
  }

  const { ffmpeg, python } = resolveBinaries();
  if (!ffmpeg) throw new Error('ffmpeg binary not found');
  if (!python) throw new Error('Python environment (.venv) not found');
  const visualCkptPath = path.join(jobDir, 'visual_timeline.json');
  const parsedVis = resume ? readJsonSafe(visualCkptPath, null) : null;
  const savedVisual = Array.isArray(parsedVis) && parsedVis.length > 0 ? parsedVis : null;

  let visualChild = null;
  const visualPromise = savedVisual
    ? Promise.resolve(savedVisual)
    : detectVisualActivity(sourcePath, currentJob.duration_sec, {
        onChild: child => {
          visualChild = child;
          registerChild?.(child);
        },
      }).then(vt => {
        try { fs.writeFileSync(visualCkptPath, JSON.stringify(vt)); } catch {}
        return vt;
      });
  const whisperRt = await probeWhisperRuntime();
  const plan = await computeResourcePlan({ whisperCuda: Boolean(whisperRt?.cuda) });

  let segments;
  let audioTimeline = [];
  let audioPeaks = [];
  let payloadLanguage = 'auto';
  const wavTmpPath = wavPath + '.tmp.wav';
  try {
    if (act?.pauseRequested || act?.cancelled) throw new Error('Paused by user');
    const hasCompleteWav = (resume || cfg.media.parallelIngestWhisper) && fs.existsSync(wavPath) && fs.statSync(wavPath).size > 4096;
    if (!hasCompleteWav) {
      removeFileSafeSync(wavPath);
      updateStage(db, jobId, 'transcribe', { progress: 6, note: 'Extracting 16kHz WAV audio + scanning scene cuts…' });
      const wavParser = createFfmpegProgressParser(currentJob.duration_sec, ({ ratio, speed, etaSec }) => {
        const etaTxt = etaSec != null ? ` · ETA ${formatEta(etaSec)}` : '';
        updateStage(db, jobId, 'transcribe', {
          progress: 6 + Math.round(ratio * 9),
          note: `Extracting 16kHz audio (${Math.round(ratio * 100)}% @ ${speed}${etaTxt}) + scanning visual cuts…`,
        });
      });
      const exRes = await runProcess(ffmpeg, [
        '-y', '-threads', '0', '-i', sourcePath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-progress', 'pipe:1', '-nostats', wavTmpPath,
      ], { onChild: registerChild, idleTimeoutMs: cfg.media.ffmpegIdleTimeoutMs, onStdout: wavParser });
      if (exRes.code !== 0 || !fs.existsSync(wavTmpPath)) {
        removeFileSafeSync(wavTmpPath);
        throw new Error(`Audio extraction failed: ${exRes.stderr.slice(-400)}`);
      }
      renameWithRetrySync(wavTmpPath, wavPath);
    }

    if (act?.pauseRequested || act?.cancelled) throw new Error('Paused by user');
    const modelName = cfg.whisper.model;
    const scriptPath = path.join(PROJECT_ROOT, 'scripts', 'transcribe.py');
    const modeTag = whisperRt?.cuda
      ? 'CUDA GPU'
      : (currentJob.duration_sec >= 240 && plan.whisperWorkers > 1 ? `${plan.whisperWorkers}x CPU shards` : `${plan.cpuBudget}x CPU threads`);
    updateStage(db, jobId, 'transcribe', { progress: 15, note: `${resume ? 'Resuming' : 'Transcribing'} (${modelName}, ${modeTag}) + visual scene analysis…` });

    const savedTx = resume ? readJsonSafe(transcriptJsonPath, null) : null;
    let payload = Array.isArray(savedTx?.segments) && savedTx.segments.length > 0 ? savedTx : null;
    if (!payload) {
      payload = await runParallelWhisper({
        python,
        scriptPath,
        wavPath,
        transcriptJsonPath,
        modelName,
        durationSec: currentJob.duration_sec,
        plan,
        whisperCfg: cfg.whisper,
        vocabularyPrompt: currentJob.vocabulary_prompt,
        sourceLanguage: currentJob.source_language,
        resume,
        act,
        registerChild,
        onProgress: (pct, latest) => {
          const mapped = 15 + Math.round(Math.max(0, Math.min(100, Number(pct) || 0)) * 0.75);
          updateStage(db, jobId, 'transcribe', { progress: mapped, note: `Transcribing (${modelName}): ${latest}` });
        },
      });
    }

    payloadLanguage = payload.language || 'auto';
    let diarNote = '';
    if (cfg.whisper.diarize !== false && payload.segments?.length > 0) {
      const audioSrc = fs.existsSync(wavPath) ? wavPath : sourcePath;
      const diar = await diarizeTranscriptSegments({ audioPath: audioSrc, segments: payload.segments, onChild: registerChild });
      if (diar.diarized) {
        payload = { ...payload, segments: diar.segments };
        diarNote = `, speakers=${diar.speakers.length} (${diar.engine})`;
      }
    }
    segments = commitTranscriptPayload(db, jobId, payload);
    updateJob(db, jobId, { whisper_model: cfg.whisper.model, whisper_beam_size: cfg.whisper.beamSize });

    updateStage(db, jobId, 'transcribe', { progress: 93, note: `Finalizing audio peaks${diarNote} & visual scene timeline…` });

    audioTimeline = Array.isArray(payload.audio_timeline) ? payload.audio_timeline : [];
    audioPeaks = audioTimeline.length > 0
      ? peaksFromAudioTimeline(audioTimeline)
      : await detectAudioPeaks(wavPath, { onChild: registerChild });
    try { fs.writeFileSync(path.join(jobDir, 'audio_peaks.json'), JSON.stringify(audioPeaks)); } catch {}
    removeFileSafeSync(wavPath);
  } catch (err) {
    killProcessTree(visualChild);
    await visualPromise.catch(() => []);
    throw err;
  }

  let visualTimeline = await visualPromise;
  if (Number(currentJob.duration_sec) > 90 && audioPeaks.length > 0 && sourcePath && fs.existsSync(sourcePath)) {
    const denseSamples = await sampleVisualActivityWindows(sourcePath, audioPeaks.slice(0, 8), { onChild: registerChild }).catch(() => []);
    if (denseSamples.length > 0) {
      const bySec = new Map(visualTimeline.map(v => [Math.floor(v.t), v]));
      for (const ds of denseSamples) {
        const sec = Math.floor(ds.t);
        const prev = bySec.get(sec);
        if (!prev || ds.mafd > prev.mafd || ds.sceneScore > prev.sceneScore) bySec.set(sec, ds);
      }
      visualTimeline = [...bySec.values()].sort((a, b) => a.t - b.t);
    }
  }
  removeFileSafeSync(visualCkptPath);
  const { heatmap, chapters } = loadSavedSignals(jobDir);
  const initialProfile = buildMultimodalProfile({
    durationSec: currentJob.duration_sec,
    segments,
    audioTimeline,
    visualTimeline,
    heatmap,
    preset: currentJob.preset,
  });
  persistSignalsJson(jobDir, { audioTimeline, visualTimeline, heatmap, chapters, profile: initialProfile });

  return {
    audioPeaks,
    note: `Transcribed ${segments.length} segments (${cfg.whisper.model}, lang=${payloadLanguage}) + ${audioTimeline.length}s audio & ${visualTimeline.length} visual samples.`,
  };
}
