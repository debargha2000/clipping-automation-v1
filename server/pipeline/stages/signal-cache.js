import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe } from '../../infra/process.js';
import { selectSpacedAudioPeaks } from '../probe.js';
import {
  buildMultimodalProfile,
  detectVisualActivity,
  downsampleCurve,
} from '../signals.js';
import { detectSportsMoments, sportsEventsToTimeline } from '../sports.js';

export function copyCachedJobArtifacts(srcJobDir, destJobDir, filenames) {
  for (const fname of filenames || []) {
    const cachedFile = path.join(srcJobDir, fname);
    if (fs.existsSync(cachedFile)) {
      try { fs.copyFileSync(cachedFile, path.join(destJobDir, fname)); } catch {}
    }
  }
}

export function loadSavedSignals(jobDir) {
  const s = readJsonSafe(path.join(jobDir, 'signals.json'), {});
  const ss = readJsonSafe(path.join(jobDir, 'source_signals.json'), {});
  const peaksRaw = readJsonSafe(path.join(jobDir, 'audio_peaks.json'), []);

  const audioTimeline = Array.isArray(s.audioTimeline) ? s.audioTimeline : [];
  const visualTimeline = Array.isArray(s.visualTimeline) ? s.visualTimeline : [];
  const heatmap = Array.isArray(s.heatmap) && s.heatmap.length > 0 ? s.heatmap : (Array.isArray(ss.heatmap) ? ss.heatmap : []);
  const chapters = Array.isArray(s.chapters) && s.chapters.length > 0 ? s.chapters : (Array.isArray(ss.chapters) ? ss.chapters : []);
  const audioPeaks = Array.isArray(peaksRaw) ? peaksRaw : [];
  return { audioTimeline, visualTimeline, heatmap, chapters, audioPeaks };
}

export function peaksFromAudioTimeline(audioTimeline, limit = 40) {
  const samples = (Array.isArray(audioTimeline) ? audioTimeline : [])
    .filter(a => Number.isFinite(Number(a.rms_db)))
    .map(a => ({ t: Number(a.t), db: Number(a.rms_db) }));
  return selectSpacedAudioPeaks(samples, { limit, minGapSec: 2.5 });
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
    if (job.preset === 'sports' || job.sport_type) {
      const sportEvts = await detectSportsMoments({
        videoPath: job.source_path,
        sport: job.sport_type || 'soccer',
        durationSec: job.duration_sec,
        onChild,
      });
      if (sportEvts.length > 0) {
        visualTimeline = [...visualTimeline, ...sportsEventsToTimeline(sportEvts, job.duration_sec)]
          .sort((a, b) => a.t - b.t);
      }
    }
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
  return { audioPeaks, multimodalProfile, chapters: saved.chapters || [] };
}
