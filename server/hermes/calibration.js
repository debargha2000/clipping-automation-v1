import { scoreClipWithMemory, weightForTag } from './memory.js';

export function computeTimelineBuckets(clips, durationSec) {
  const dur = Math.max(1, Number(durationSec) || 0);
  const bucketCount = dur > 1200 ? Math.min(12, Math.max(4, Math.round(dur / 1800))) : 4;
  const hit = new Set();
  const counts = new Array(bucketCount).fill(0);
  for (const c of clips || []) {
    const mid = (Number(c.start_sec || 0) + Number(c.end_sec || 0)) * 0.5;
    const b = Math.min(bucketCount - 1, Math.max(0, Math.floor((mid / dur) * bucketCount)));
    hit.add(b);
    counts[b]++;
  }
  return { covered: hit.size, total: bucketCount, counts };
}

function summarizeScores(rows, field, durationSec) {
  const vals = rows.map(r => Number(r[field] || 0)).sort((a, b) => a - b);
  if (vals.length === 0) return { min: 0, p50: 0, max: 0, spread: 0, bucketCoverage: 0, bucketTotal: 4 };
  const min = vals[0];
  const max = vals[vals.length - 1];
  const p50 = vals[Math.floor(vals.length / 2)];
  const buckets = computeTimelineBuckets(rows, durationSec);
  const approvedRows = rows.filter(r => r.status === 'approved');
  const topCutoff = vals[Math.floor(vals.length * 0.5)] ?? p50;
  const approvedTopHalfRate = approvedRows.length
    ? Number((approvedRows.filter(r => Number(r[field]) >= topCutoff).length / approvedRows.length).toFixed(2))
    : null;
  return { min, p50, max, spread: max - min, bucketCoverage: buckets.covered, bucketTotal: buckets.total, approvedTopHalfRate };
}

/**
 * Offline calibration scorer reducing >=84 compression while penalizing same-bucket overcrowding.
 * Used for offline A/B comparison on transcripts & feedback before tuning production weights.
 */
export function scoreClipCalibrated({
  baseScore = 55,
  tags = [],
  hook = '',
  memory = [],
  bucketRank = 0,
  minObservedBase = 70,
  maxObservedBase = 95,
}) {
  const baseNum = Number(baseScore) || 55;
  const span = Math.max(6, maxObservedBase - minObservedBase);
  // Stretch compressed top band [minObserved..maxObserved] across [58..92] before memory adjustments.
  const norm = Math.max(0, Math.min(1, (baseNum - minObservedBase) / span));
  const stretchedBase = span <= 14 ? 58 + norm * 32 : baseNum;

  let boost = 0;
  for (const t of tags || []) boost += (weightForTag(memory, t) - 1.0) * 30;
  const hookWords = String(hook || '').trim().split(/\s+/).filter(Boolean).length;
  boost += (weightForTag(memory, hookWords <= 6 ? 'hook_short' : 'hook_long') - 1.0) * 20;
  if (hookWords > 0 && hookWords <= 6) boost += 3;
  else if (hookWords > 10) boost -= 3;

  const diversityPenalty = Math.max(0, bucketRank) * 2.5;
  const raw = stretchedBase + boost - diversityPenalty;
  const shaped = raw <= 74 ? raw : 74 + (raw - 74) * 0.72;
  return {
    score: Math.max(1, Math.min(99, Math.round(shaped))),
    feedback_boost: Number(boost.toFixed(2)),
    diversity_penalty: diversityPenalty,
  };
}

export function compareScoringModels({ clips = [], durationSec = 0, memory = [] }) {
  const dur = Math.max(1, Number(durationSec) || Math.max(1, ...clips.map(c => Number(c.end_sec || 0))));
  const baseVals = clips.map(c => Number(c.base_score ?? c.score ?? 55));
  const minBase = baseVals.length ? Math.min(...baseVals) : 70;
  const maxBase = baseVals.length ? Math.max(...baseVals) : 95;
  const bucketCount = dur > 1200 ? Math.min(12, Math.max(4, Math.round(dur / 1800))) : 4;
  const seenPerBucket = new Map();

  const sortedByBase = [...clips].sort((a, b) => Number(b.base_score ?? b.score) - Number(a.base_score ?? a.score));
  const rankById = new Map();
  for (const c of sortedByBase) {
    const mid = (Number(c.start_sec || 0) + Number(c.end_sec || 0)) * 0.5;
    const b = Math.min(bucketCount - 1, Math.max(0, Math.floor((mid / dur) * bucketCount)));
    const prev = seenPerBucket.get(b) || 0;
    rankById.set(c.id || `${c.start_sec}:${c.end_sec}`, prev);
    seenPerBucket.set(b, prev + 1);
  }

  const rows = clips.map(c => {
    const key = c.id || `${c.start_sec}:${c.end_sec}`;
    const cur = scoreClipWithMemory({ baseScore: c.base_score ?? c.score, tags: c.tags, hook: c.hook, memory });
    const cal = scoreClipCalibrated({
      baseScore: c.base_score ?? c.score,
      tags: c.tags,
      hook: c.hook,
      memory,
      bucketRank: rankById.get(key) || 0,
      minObservedBase: minBase,
      maxObservedBase: maxBase,
    });
    return {
      ...c,
      currentScore: cur.score,
      calibratedScore: cal.score,
      delta: cal.score - cur.score,
      feedbackBoost: cal.feedback_boost,
    };
  });

  return {
    current: summarizeScores(rows, 'currentScore', dur),
    calibrated: summarizeScores(rows, 'calibratedScore', dur),
    rows,
  };
}
