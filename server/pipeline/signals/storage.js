import fs from 'node:fs';
import path from 'node:path';

export function downsampleCurve(curve, maxBins = 160) {
  if (!Array.isArray(curve) || curve.length === 0) return [];
  if (curve.length <= maxBins) return curve.map(v => Number(Number(v).toFixed(2)));
  const out = [];
  const step = curve.length / maxBins;
  for (let i = 0; i < maxBins; i++) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let peak = 0;
    for (let k = start; k < end && k < curve.length; k++) {
      if (curve[k] > peak) peak = curve[k];
    }
    out.push(Number(peak.toFixed(2)));
  }
  return out;
}

export function loadSignalsOverview(jobsDir, jobId) {
  const signalsPath = path.join(jobsDir, jobId, 'signals.json');
  if (!fs.existsSync(signalsPath)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(signalsPath, 'utf8'));
    return {
      hasAudio: Array.isArray(data.audioTimeline) && data.audioTimeline.length > 0,
      hasVisual: Array.isArray(data.visualTimeline) && data.visualTimeline.length > 0,
      hasHeatmap: Array.isArray(data.heatmap) && data.heatmap.length > 0,
      chapters: Array.isArray(data.chapters) ? data.chapters : [],
      hotspots: Array.isArray(data.hotspots) ? data.hotspots : [],
      curve: Array.isArray(data.curveSummary) ? data.curveSummary : [],
    };
  } catch {
    return null;
  }
}
