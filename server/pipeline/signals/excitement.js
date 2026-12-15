import { collectSpeechTimeline, snapPeakWindowBounds } from './speech.js';
import { rollingZScores, trailingDeltaSeries } from './stats.js';

export const PRESET_SIGNAL_WEIGHTS = {
  gaming: { audio: 0.30, onset: 0.22, visual: 0.24, speech: 0.14, lexical: 0.10, heatmap: 0.25 },
  podcast: { audio: 0.22, onset: 0.16, visual: 0.06, speech: 0.32, lexical: 0.24, heatmap: 0.25 },
  irl: { audio: 0.28, onset: 0.22, visual: 0.18, speech: 0.18, lexical: 0.14, heatmap: 0.25 },
  reaction: { audio: 0.28, onset: 0.24, visual: 0.20, speech: 0.16, lexical: 0.12, heatmap: 0.25 },
};

function summarizeSliceStats(slice, minInit = 0) {
  return {
    maxAudioZ: Math.max(minInit, ...slice.map(x => x.audioZ)),
    maxVisualZ: Math.max(minInit, ...slice.map(x => x.visualZ)),
    hasSceneCut: slice.some(x => x.sceneScore >= 8),
    maxSpeechZ: Math.max(minInit, ...slice.map(x => (x.wps >= 2.2 ? x.speechZ : 0))),
    hasPause: slice.some(x => x.pauseBefore),
    maxHeat: Math.max(0, ...slice.map(x => x.heatmap)),
  };
}

/**
 * Fuses acoustic dynamics, visual motion/scene cuts, speech cadence, lexical signals,
 * and VOD crowd heatmap into a 1Hz composite curve and peak-anchored hotspots.
 */
export function buildMultimodalProfile({
  durationSec,
  segments = [],
  audioTimeline = [],
  visualTimeline = [],
  heatmap = [],
  preset = 'gaming',
  signalWeights = null,
  hotspotBounds = null,
}) {
  const dur = Math.max(2, Number(durationSec) || 30);
  const totalSecs = Math.max(2, Math.ceil(dur));
  const presetWeights = PRESET_SIGNAL_WEIGHTS[preset] || PRESET_SIGNAL_WEIGHTS.gaming;
  const weights = signalWeights ? { ...presetWeights, ...signalWeights } : presetWeights;

  const hasAudio = audioTimeline.length > 0;
  const audioDb = new Array(totalSecs).fill(-45);
  for (const a of audioTimeline) {
    const t = Math.min(totalSecs - 1, Math.max(0, Math.floor(Number(a.t) || 0)));
    audioDb[t] = Math.max(audioDb[t], Number(a.rms_db ?? -45));
  }
  const rawAudioZ = hasAudio ? rollingZScores(audioDb) : new Array(totalSecs).fill(0);
  const rawOnset = hasAudio ? trailingDeltaSeries(audioDb, 10).map(d => Math.min(4, d / 4)) : new Array(totalSecs).fill(0);

  const hasVisual = visualTimeline.length > 0;
  const mafdArr = new Array(totalSecs).fill(0);
  const sceneArr = new Array(totalSecs).fill(0);
  for (const v of visualTimeline) {
    const t = Math.min(totalSecs - 1, Math.max(0, Math.floor(Number(v.t) || 0)));
    mafdArr[t] = Math.max(mafdArr[t], Number(v.mafd) || 0);
    sceneArr[t] = Math.max(sceneArr[t], Number(v.sceneScore) || 0);
  }
  const visualZ = hasVisual ? rollingZScores(mafdArr) : new Array(totalSecs).fill(0);

  const heatmapArr = new Array(totalSecs).fill(0);
  for (const h of heatmap || []) {
    const s0 = Math.max(0, Math.floor(h.start_sec));
    const s1 = Math.min(totalSecs - 1, Math.floor(h.end_sec));
    for (let t = s0; t <= s1; t++) heatmapArr[t] = Math.max(heatmapArr[t], h.value);
  }

  const { wps, pauseBefore, lexical, sortedSegs } = collectSpeechTimeline(segments, totalSecs);
  const speechZ = rollingZScores(wps, 30, 0.9);

  const isStatic = new Array(totalSecs).fill(false);
  if (hasVisual) {
    let run = 0;
    for (let i = 0; i < totalSecs; i++) {
      run = mafdArr[i] < 0.2 ? run + 1 : 0;
      if (run >= 4) {
        for (let k = Math.max(0, i - run + 1); k <= i; k++) isStatic[k] = true;
      }
    }
  }

  const curve = new Array(totalSecs).fill(0);
  const perSec = new Array(totalSecs);
  for (let t = 0; t < totalSecs; t++) {
    const aNorm = Math.max(0, rawAudioZ[t]);
    const oNorm = Math.max(0, rawOnset[t]);
    const vNorm = Math.max(0, visualZ[t]) + (sceneArr[t] >= 8 ? 1.5 : 0);
    const sNorm = Math.max(0, speechZ[t]) + pauseBefore[t] * 1.1;
    const lNorm = lexical[t];
    const hNorm = heatmapArr[t] * 3.5;

    let raw = (
      weights.audio * aNorm +
      weights.onset * oNorm +
      weights.visual * vNorm +
      weights.speech * sNorm +
      weights.lexical * lNorm +
      weights.heatmap * hNorm
    );
    if (isStatic[t] && wps[t] === 0 && aNorm < 0.5) raw *= 0.4;

    curve[t] = Number(raw.toFixed(3));
    perSec[t] = {
      t,
      audioZ: Number(rawAudioZ[t].toFixed(2)),
      onsetDb: Number((rawOnset[t] * 4).toFixed(1)),
      visualZ: Number(visualZ[t].toFixed(2)),
      sceneScore: sceneArr[t],
      wps: Number(wps[t].toFixed(1)),
      speechZ: Number(speechZ[t].toFixed(2)),
      pauseBefore: pauseBefore[t] > 0,
      heatmap: Number(heatmapArr[t].toFixed(2)),
      rawScore: curve[t],
    };
  }

  const smoothed = curve.map((_, idx) => {
    const lo = Math.max(0, idx - 1);
    const hi = Math.min(totalSecs - 1, idx + 1);
    let sum = 0;
    for (let k = lo; k <= hi; k++) sum += curve[k];
    return sum / (hi - lo + 1);
  });

  const sortedSmooth = [...smoothed].sort((a, b) => a - b);
  const p50 = sortedSmooth[Math.floor(sortedSmooth.length * 0.5)] || 0;
  const peakMax = Math.max(0.5, sortedSmooth[sortedSmooth.length - 1] || 1);

  const candidates = [];
  for (let t = 0; t < totalSecs; t++) {
    const val = smoothed[t];
    const leftOk = t === 0 || val >= smoothed[t - 1];
    const rightOk = t === totalSecs - 1 || val >= smoothed[t + 1];
    if (leftOk && rightOk && (val > p50 * 1.08 || totalSecs <= 30)) {
      candidates.push({ t, val });
    }
  }
  candidates.sort((a, b) => b.val - a.val);

  const minPeakSep = totalSecs < 40 ? 3 : 18;
  const maxHotspots = Math.min(80, Math.max(4, Math.ceil(dur / 30)));
  const hotspots = [];

  for (const c of candidates) {
    if (hotspots.length >= maxHotspots) break;
    if (hotspots.some(h => Math.abs(h.peak_sec - c.t) < minPeakSep)) continue;

    const bounds = snapPeakWindowBounds({ peakSec: c.t, durationSec: dur, sortedSegs, wps, audioZ: rawAudioZ, lexical, curve: smoothed, boundsScale: hotspotBounds });
    const winSlice = perSec.slice(Math.max(0, Math.floor(bounds.start_sec)), Math.min(totalSecs, Math.ceil(bounds.end_sec)));
    const stats = summarizeSliceStats(winSlice, 0);

    const reasons = [];
    if (stats.maxAudioZ >= 1.5) reasons.push(`Audio spike (+${stats.maxAudioZ.toFixed(1)}σ)`);
    if (stats.hasSceneCut || stats.maxVisualZ >= 1.5) reasons.push('Visual scene burst');
    if (stats.maxSpeechZ >= 1.3) reasons.push('Rapid speech cadence');
    if (stats.hasPause) reasons.push('Pause→punchline');
    if (stats.maxHeat >= 0.65) reasons.push(`Most Replayed (${Math.round(stats.maxHeat * 100)}%)`);
    if (reasons.length === 0 && winSlice.some(x => lexical[x.t] >= 0.8)) reasons.push('High emotional hook');

    const strength = Math.min(1, c.val / Math.max(2.2, peakMax));
    const evidenceBoost = Math.min(14, reasons.length * 4.5);
    hotspots.push({
      peak_sec: c.t,
      start_sec: bounds.start_sec,
      end_sec: bounds.end_sec,
      peak_score: Math.max(35, Math.min(93, Math.round(38 + strength * 42 + evidenceBoost))),
      signal_count: reasons.length,
      reasons,
    });
  }

  return {
    durationSec: dur,
    hasAudio,
    hasVisual,
    hasHeatmap: heatmapArr.some(v => v > 0),
    curve: smoothed.map(v => Number(v.toFixed(3))),
    perSec,
    hotspots,
  };
}

/**
 * Evaluate how strongly a clip window [startSec, endSec] aligns with multimodal peak signals.
 */
export function scoreWindowMultimodalAlignment(profile, startSec, endSec) {
  if (!profile || !Array.isArray(profile.perSec) || profile.perSec.length === 0) {
    return { bonus: 0, peakCount: 0, reasons: [] };
  }
  const lo = Math.max(0, Math.floor(Number(startSec) || 0));
  const hi = Math.min(profile.perSec.length - 1, Math.ceil(Number(endSec) || lo));
  const slice = profile.perSec.slice(lo, hi + 1);
  if (slice.length === 0) return { bonus: 0, peakCount: 0, reasons: [] };

  const stats = summarizeSliceStats(slice, -2);
  const matchedHotspots = (profile.hotspots || []).filter(
    h => h.peak_sec >= Number(startSec) && h.peak_sec <= Number(endSec) && h.signal_count >= 1
  );

  const reasons = [];
  let hits = 0;
  if (stats.maxAudioZ >= 1.4) { hits++; reasons.push(`Audio +${stats.maxAudioZ.toFixed(1)}σ`); }
  if (stats.hasSceneCut || stats.maxVisualZ >= 1.5) { hits++; reasons.push('Scene burst'); }
  if (stats.maxSpeechZ >= 1.3) { hits++; reasons.push('Fast speech'); }
  if (stats.hasPause) { hits++; reasons.push('Pause→punchline'); }
  if (stats.maxHeat >= 0.6) { hits++; reasons.push(`Heatmap ${Math.round(stats.maxHeat * 100)}%`); }

  const bonus = matchedHotspots.length > 0 || hits >= 2
    ? Math.min(10, 3 + hits * 2)
    : hits === 1
      ? 2
      : (profile.hasAudio && profile.hasVisual)
        ? -12
        : (profile.hasAudio || profile.hasVisual) ? -8 : 0;

  return { bonus, peakCount: matchedHotspots.length, reasons };
}
