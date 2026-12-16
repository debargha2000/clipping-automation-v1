import { normalizeHookText } from '../hermes/memory.js';
import { selectClipsHeuristicFallback } from '../hermes/heuristics.js';
import { selectSpacedAudioPeaks } from '../pipeline/probe.js';
import { buildMultimodalProfile } from '../pipeline/signals.js';
import { evaluateWindows } from './benchmark-metrics.js';
import { gridSearchWeights } from './weight-search.js';

export { gridSearchWeights };

export const SCORING_PRESETS = new Set(['gaming', 'irl', 'podcast', 'reaction']);

export function validateScoringCase(caseData) {
  if (!caseData || typeof caseData !== 'object') throw new Error('case must be a JSON object');
  const durationSec = Number(caseData.durationSec);
  if (!Number.isFinite(durationSec) || durationSec <= 0) throw new Error('durationSec must be a positive number');
  if (!Array.isArray(caseData.segments)) throw new Error('segments must be an array');
  const goldenWindows = caseData.goldenWindows;
  if (!Array.isArray(goldenWindows) || goldenWindows.length === 0) throw new Error('goldenWindows must be a non-empty array');
  for (const win of goldenWindows) {
    const start = Number(win?.start_sec ?? win?.start);
    const end = Number(win?.end_sec ?? win?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      throw new Error(`invalid golden window [${win?.start_sec}, ${win?.end_sec}]`);
    }
  }
  const preset = String(caseData.preset || 'gaming');
  if (!SCORING_PRESETS.has(preset)) throw new Error(`unsupported preset "${preset}"`);
  const targetCount = caseData.targetCount == null
    ? goldenWindows.length
    : Math.max(1, Math.min(200, Math.round(Number(caseData.targetCount)) || goldenWindows.length));
  return {
    durationSec,
    preset,
    targetCount,
    segments: caseData.segments,
    audioTimeline: Array.isArray(caseData.audioTimeline) ? caseData.audioTimeline : [],
    visualTimeline: Array.isArray(caseData.visualTimeline) ? caseData.visualTimeline : [],
    heatmap: Array.isArray(caseData.heatmap) ? caseData.heatmap : [],
    goldenWindows,
    audioPeaks: Array.isArray(caseData.audioPeaks) ? caseData.audioPeaks : null,
  };
}

export function evaluateScoringCase(caseData, memory, { signalWeights = null, hotspotBounds = null } = {}) {
  const validated = validateScoringCase(caseData);
  const profile = buildMultimodalProfile({
    durationSec: validated.durationSec,
    segments: validated.segments,
    audioTimeline: validated.audioTimeline,
    visualTimeline: validated.visualTimeline,
    heatmap: validated.heatmap,
    preset: validated.preset,
    signalWeights,
    hotspotBounds,
  });
  const audioPeaks = validated.audioPeaks || selectSpacedAudioPeaks(
    validated.audioTimeline.map(a => ({ t: a.t, db: a.rms_db })),
    { limit: 40, minGapSec: 2.5 },
  );
  const predicted = selectClipsHeuristicFallback({
    segments: validated.segments,
    durationSec: validated.durationSec,
    preset: validated.preset,
    targetCount: validated.targetCount,
    memory,
    audioPeaks,
    multimodalProfile: profile,
  });

  const hotspotPeakErrorsSec = validated.goldenWindows.map(golden => {
    const center = (Number(golden.start_sec ?? golden.start) + Number(golden.end_sec ?? golden.end)) / 2;
    const nearest = (profile.hotspots || []).reduce(
      (best, h) => (Math.abs(h.peak_sec - center) < Math.abs(best - center) ? h.peak_sec : best),
      center,
    );
    return Number(Math.abs(nearest - center).toFixed(2));
  });

  return {
    preset: validated.preset,
    language: String(caseData.language || 'unknown'),
    hotspots: profile.hotspots.length,
    hotspotPeakErrorsSec,
    selection: evaluateWindows(validated.goldenWindows, predicted),
    predicted: predicted.map(c => ({
      start_sec: c.start_sec,
      end_sec: c.end_sec,
      score: c.score,
      hook: normalizeHookText(c.hook || ''),
    })),
  };
}

export function summarizeScoringByGroup(outcomes, key = 'preset') {
  const buckets = new Map();
  for (const o of outcomes || []) {
    if (!o?.selection) continue;
    const k = String(o[key] || 'unknown');
    const b = buckets.get(k) || { group: k, cases: 0, precisionSum: 0, recallSum: 0, f1Sum: 0 };
    b.cases++;
    b.precisionSum += Number(o.selection.precision || 0);
    b.recallSum += Number(o.selection.recall || 0);
    b.f1Sum += Number(o.selection.f1 || 0);
    buckets.set(k, b);
  }
  return [...buckets.values()].map(b => ({
    [key]: b.group,
    cases: b.cases,
    meanPrecision: Number((b.precisionSum / b.cases).toFixed(4)),
    meanRecall: Number((b.recallSum / b.cases).toFixed(4)),
    meanF1: Number((b.f1Sum / b.cases).toFixed(4)),
  }));
}
