import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../../config.js';
import { findReusableSourceJob, getJobBundle, replaceTranscript, updateStage } from '../../db/repositories.js';
import { runProcess } from '../../infra/process.js';
import { PROJECT_ROOT, resolveBinaries } from '../../paths.js';
import { detectAudioPeaks } from '../media.js';
import { buildMultimodalProfile, detectVisualActivity } from '../signals.js';
import { loadSavedSignals, peaksFromAudioTimeline, persistSignalsJson } from './signal-cache.js';

export async function executeTranscribeStage({
  db,
  jobId,
  jobsDir,
  jobDir,
  sourcePath,
  wavPath,
  transcriptJsonPath,
  fromStage,
  registerChild,
}) {
  const currentJob = getJobBundle(db, jobId).job;
  if (fromStage !== 'transcribe' && currentJob.source_key) {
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
  updateStage(db, jobId, 'transcribe', { note: 'Extracting 16kHz mono audio via FFmpeg…' });
  const exRes = await runProcess(ffmpeg, [
    '-y', '-i', sourcePath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wavPath,
  ], { onChild: registerChild, idleTimeoutMs: cfg.media.ffmpegIdleTimeoutMs });
  if (exRes.code !== 0 || !fs.existsSync(wavPath)) {
    throw new Error(`Audio extraction failed: ${exRes.stderr.slice(-400)}`);
  }

  const modelName = cfg.whisper.model;
  const scriptPath = path.join(PROJECT_ROOT, 'scripts', 'transcribe.py');
  updateStage(db, jobId, 'transcribe', { note: `Transcribing audio & computing acoustic profile (${modelName})…` });
  const trRes = await runProcess(python, [scriptPath, wavPath, transcriptJsonPath, modelName], {
    timeoutMs: cfg.whisper.timeoutMs,
    idleTimeoutMs: cfg.whisper.idleTimeoutMs,
    onChild: registerChild,
    onStderr: chunk => {
      const matches = [...chunk.matchAll(/\[progress\]\s+([^\r\n]+)/g)];
      const latest = matches.at(-1)?.[1];
      if (latest) updateStage(db, jobId, 'transcribe', { note: `Transcribing (${modelName}): ${latest}` });
    },
  });
  if (trRes.code !== 0 || !fs.existsSync(transcriptJsonPath)) {
    const partialPath = transcriptJsonPath + '.partial.json';
    const partialHint = fs.existsSync(partialPath)
      ? ` Partial progress preserved at ${partialPath} — retrying the transcribe stage restarts from scratch, but progress up to the failure point is inspectable there.`
      : '';
    throw new Error(`Whisper transcription failed: ${(trRes.stderr || trRes.stdout).trim().slice(-500)}${partialHint}`);
  }

  const payload = JSON.parse(fs.readFileSync(transcriptJsonPath, 'utf8'));
  const segments = Array.isArray(payload.segments) ? payload.segments : [];
  replaceTranscript(db, jobId, segments);
  if (segments.length === 0) {
    throw new Error('No speech detected in this video (0 transcript segments). ClipSmith needs spoken dialogue to select clips and sync captions — check the source has clear speech, or try a different section/file.');
  }

  const audioTimeline = Array.isArray(payload.audio_timeline) ? payload.audio_timeline : [];
  const audioPeaks = audioTimeline.length > 0
    ? peaksFromAudioTimeline(audioTimeline)
    : await detectAudioPeaks(wavPath, { onChild: registerChild });
  try { fs.writeFileSync(path.join(jobDir, 'audio_peaks.json'), JSON.stringify(audioPeaks)); } catch {}
  try { fs.unlinkSync(wavPath); } catch {}

  updateStage(db, jobId, 'transcribe', { note: 'Analyzing visual motion & scene changes (FFmpeg scdet)…' });
  const visualTimeline = await detectVisualActivity(sourcePath, currentJob.duration_sec, { onChild: registerChild });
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
    note: `Transcribed ${segments.length} segments (${modelName}, lang=${payload.language || 'auto'}) + ${audioTimeline.length}s audio & ${visualTimeline.length} visual samples.`,
  };
}
