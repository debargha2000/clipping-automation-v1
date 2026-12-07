import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../../config.js';
import { findReusableSourceJob, getJobBundle, replaceTranscript, updateStage } from '../../db/repositories.js';
import { renameWithRetrySync, runProcess, killProcessTree } from '../../infra/process.js';
import { PROJECT_ROOT, resolveBinaries } from '../../paths.js';
import { detectAudioPeaks, probeWhisperRuntime } from '../media.js';
import { createFfmpegProgressParser, formatEta } from '../progress.js';
import { computeResourcePlan } from '../resources.js';
import { buildMultimodalProfile, detectVisualActivity } from '../signals.js';
import { loadSavedSignals, peaksFromAudioTimeline, persistSignalsJson } from './signal-cache.js';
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
  const currentJob = getJobBundle(db, jobId).job;
  if (fromStage !== 'transcribe' && !resume && currentJob.source_key) {
    const reusable = findReusableSourceJob(db, currentJob.source_key, jobId);
    if (reusable && reusable.seg_count > 0) {
      const cachedSegments = getJobBundle(db, reusable.id)?.transcript || [];
      if (cachedSegments.length > 0) {
        replaceTranscript(db, jobId, cachedSegments);
        for (const fname of ['audio_peaks.json', 'signals.json', 'source_signals.json']) {
          const cachedFile = path.join(jobsDir, reusable.id, fname);
          if (fs.existsSync(cachedFile)) {
            try { fs.copyFileSync(cachedFile, path.join(jobDir, fname)); } catch {}
          }
        }
        const saved = loadSavedSignals(jobDir);
        return {
          audioPeaks: saved.audioPeaks,
          note: `Reused cached transcript (${cachedSegments.length} segments) from job ${reusable.id.slice(0, 8)}.`,
        };
      }
    }
  }

  const { ffmpeg, python } = resolveBinaries();
  if (!ffmpeg) throw new Error('ffmpeg binary not found');
  if (!python) throw new Error('Python environment (.venv) not found');

  const cfg = getConfig();
  const visualCkptPath = path.join(jobDir, 'visual_timeline.json');
  let savedVisual = null;
  if (resume && fs.existsSync(visualCkptPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(visualCkptPath, 'utf8'));
      if (Array.isArray(parsed) && parsed.length > 0) savedVisual = parsed;
    } catch {}
  }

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
    const hasCompleteWav = resume && fs.existsSync(wavPath) && fs.statSync(wavPath).size > 4096;
    if (!hasCompleteWav) {
      try { if (fs.existsSync(wavPath)) fs.unlinkSync(wavPath); } catch {}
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
        try { fs.unlinkSync(wavTmpPath); } catch {}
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

    let payload = null;
    if (resume && fs.existsSync(transcriptJsonPath)) {
      try {
        const saved = JSON.parse(fs.readFileSync(transcriptJsonPath, 'utf8'));
        if (Array.isArray(saved?.segments) && saved.segments.length > 0) payload = saved;
      } catch {}
    }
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
    segments = Array.isArray(payload.segments) ? payload.segments : [];
    replaceTranscript(db, jobId, segments);
    if (segments.length === 0) {
      throw new Error('No speech detected in this video (0 transcript segments). ClipSmith needs spoken dialogue to select clips and sync captions — check the source has clear speech, or try a different section/file.');
    }

    updateStage(db, jobId, 'transcribe', { progress: 93, note: 'Finalizing audio peaks & visual scene timeline…' });

    audioTimeline = Array.isArray(payload.audio_timeline) ? payload.audio_timeline : [];
    audioPeaks = audioTimeline.length > 0
      ? peaksFromAudioTimeline(audioTimeline)
      : await detectAudioPeaks(wavPath, { onChild: registerChild });
    try { fs.writeFileSync(path.join(jobDir, 'audio_peaks.json'), JSON.stringify(audioPeaks)); } catch {}
    try { fs.unlinkSync(wavPath); } catch {}
  } catch (err) {
    killProcessTree(visualChild);
    await visualPromise.catch(() => []);
    throw err;
  }

  const visualTimeline = await visualPromise;
  try { if (fs.existsSync(visualCkptPath)) fs.unlinkSync(visualCkptPath); } catch {}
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
