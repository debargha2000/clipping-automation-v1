import fs from 'node:fs';
import path from 'node:path';
import {
  buildMultimodalProfile,
  detectVisualActivity,
  downsampleCurve,
} from '../signals.js';

export function loadSavedSignals(jobDir) {
  const signalsPath = path.join(jobDir, 'signals.json');
  const sourceSignalsPath = path.join(jobDir, 'source_signals.json');
  const peaksFile = path.join(jobDir, 'audio_peaks.json');

  let audioTimeline = [];
  let visualTimeline = [];
  let heatmap = [];
  let chapters = [];
  let audioPeaks = [];

  if (fs.existsSync(signalsPath)) {
    try {
      const s = JSON.parse(fs.readFileSync(signalsPath, 'utf8'));
      audioTimeline = Array.isArray(s.audioTimeline) ? s.audioTimeline : [];
      visualTimeline = Array.isArray(s.visualTimeline) ? s.visualTimeline : [];
      heatmap = Array.isArray(s.heatmap) ? s.heatmap : [];
      chapters = Array.isArray(s.chapters) ? s.chapters : [];
    } catch {}
  }
  if (fs.existsSync(sourceSignalsPath)) {
    try {
      const ss = JSON.parse(fs.readFileSync(sourceSignalsPath, 'utf8'));
      if (heatmap.length === 0 && Array.isArray(ss.heatmap)) heatmap = ss.heatmap;
      if (chapters.length === 0 && Array.isArray(ss.chapters)) chapters = ss.chapters;
    } catch {}
  }
  if (fs.existsSync(peaksFile)) {
    try { audioPeaks = JSON.parse(fs.readFileSync(peaksFile, 'utf8')); } catch {}
  }

  return { audioTimeline, visualTimeline, heatmap, chapters, audioPeaks };
}

export function peaksFromAudioTimeline(audioTimeline, limit = 40) {
  if (!Array.isArray(audioTimeline) || audioTimeline.length === 0) return [];
  const sorted = [...audioTimeline]
    .filter(a => Number.isFinite(Number(a.rms_db)))
    .sort((a, b) => Number(b.rms_db) - Number(a.rms_db));
  const peaks = [];
  for (const s of sorted) {
    if (peaks.length >= limit) break;
    const t = Number(s.t);
    if (!peaks.some(p => Math.abs(p - t) < 2.5)) peaks.push(Number(t.toFixed(2)));
  }
  return peaks.sort((a, b) => a - b);
}

export function persistSignalsJson(jobDir, { audioTimeline, visualTimeline, heatmap, chapters, profile }) {
  try {
    fs.writeFileSync(path.join(jobDir, 'signals.json'), JSON.stringify({
      version: 2,
      audioTimeline,
      visualTimeline,
      heatmap,
      chapters,
      hotspots: profile.hotspots,
      curveSummary: downsampleCurve(profile.curve, 160),
    }));
  } catch {}
}

export async function resolveMultimodalSignalsForJob({ job, jobDir, segments, onChild = null }) {
  const saved = loadSavedSignals(jobDir);
  let { audioTimeline, visualTimeline, audioPeaks } = saved;
  let dirtySignals = false;

  if (visualTimeline.length === 0 && job.source_path && fs.existsSync(job.source_path)) {
    visualTimeline = await detectVisualActivity(job.source_path, job.duration_sec, { onChild });
    dirtySignals = true;
  }

  if (audioPeaks.length === 0 && audioTimeline.length > 0) {
    audioPeaks = peaksFromAudioTimeline(audioTimeline);
  }

  const multimodalProfile = buildMultimodalProfile({
    durationSec: job.duration_sec,
    segments,
    audioTimeline,
    visualTimeline,
    heatmap: saved.heatmap,
    preset: job.preset,
  });

  if (dirtySignals || !fs.existsSync(path.join(jobDir, 'signals.json'))) {
    persistSignalsJson(jobDir, {
      audioTimeline,
      visualTimeline,
      heatmap: saved.heatmap,
      chapters: saved.chapters,
      profile: multimodalProfile,
    });
  }

  return { audioPeaks, multimodalProfile };
}
