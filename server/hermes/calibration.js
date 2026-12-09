import { countHookWords, scoreClipWithMemory, weightForTag } from './memory.js';
import { getTimelineBucketCount, timelineBucketIndex } from './transcript.js';

function computeTimelineBuckets(clips, durationSec) {
  const bucketCount = getTimelineBucketCount(durationSec);
  const hit = new Set();
  for (const c of clips || []) {
    hit.add(timelineBucketIndex(c.start_sec, c.end_sec, durationSec, bucketCount));
  }
  return { covered: hit.size, total: bucketCount };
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

export function scoreClipCalibrated({
  baseScore = 55,
  tags = [],
  hook = '',
  memory = [],
  bucketRank = 0,
  minObservedBase = 70,
  maxObservedBase = 95,
  sampleCount = 4,
}) {
  const baseNum = Number(baseScore) || 55;
  const span = maxObservedBase - minObservedBase;
  const safeSpan = Math.max(6, span);
  const norm = Math.max(0, Math.min(1, (baseNum - minObservedBase) / safeSpan));
  // Only decompress tight upper-band compression; never artificially boost low-scoring filler clusters.
  const shouldStretch = sampleCount >= 4 && minObservedBase >= 68 && span >= 2 && span <= 16;
  const stretchedBase = shouldStretch ? 58 + norm * 34 : baseNum;

  let boost = 0;
  for (const t of tags || []) boost += (weightForTag(memory, t) - 1.0) * 30;
  const hookWords = countHookWords(hook);
  boost += (weightForTag(memory, hookWords <= 6 ? 'hook_short' : 'hook_long') - 1.0) * 20;
  if (hookWords > 0 && hookWords <= 6) boost += 3;
  else if (hookWords > 10) boost -= 3;

  const diversityPenalty = Math.max(0, bucketRank) * 2.5;
  const raw = stretchedBase + boost - diversityPenalty;
  const shaped = raw <= 74 ? raw : 74 + (raw - 74) * 0.72;
  return {
    score: Math.max(1, Math.min(99, Math.round(shaped))),
    base_score: Math.max(1, Math.min(99, Math.round(baseNum))),
    feedback_boost: Number(boost.toFixed(2)),
  };
}

export function computeBucketRanks(clips = [], durationSec = 0) {
  const dur = Math.max(1, Number(durationSec) || Math.max(1, ...clips.map(c => Number(c.end_sec || 0))));
  const bucketCount = getTimelineBucketCount(dur);
  const seenPerBucket = new Map();
  const sortedByBase = [...clips].sort(
    (a, b) => Number(b.base_score ?? b.score ?? 55) - Number(a.base_score ?? a.score ?? 55)
  );
  const rankByKey = new Map();
  for (let i = 0; i < sortedByBase.length; i++) {
    const c = sortedByBase[i];
    const key = c.id || `${c.start_sec}:${c.end_sec}:${i}`;
    const b = timelineBucketIndex(c.start_sec, c.end_sec, dur, bucketCount);
    const prev = seenPerBucket.get(b) || 0;
    rankByKey.set(key, prev);
    seenPerBucket.set(b, prev + 1);
  }
  return rankByKey;
}

export function scoreBatchCalibrated(clips = [], durationSec = 0, memory = []) {
  if (!Array.isArray(clips) || clips.length === 0) return [];
  const baseVals = clips.map(c => Number(c.base_score ?? c.score ?? 55));
  const minBase = Math.min(...baseVals);
  const maxBase = Math.max(...baseVals);
  const rankByKey = computeBucketRanks(clips, durationSec);

  return clips.map((c, idx) => {
    const key = c.id || `${c.start_sec}:${c.end_sec}:${idx}`;
    const cal = scoreClipCalibrated({
      baseScore: c.base_score ?? c.score ?? 55,
      tags: c.tags || [],
      hook: c.hook || '',
      memory,
      bucketRank: rankByKey.get(key) ?? 0,
      minObservedBase: minBase,
      maxObservedBase: maxBase,
      sampleCount: clips.length,
    });
    return { ...c, ...cal };
  });
}

export function compareScoringModels({ clips = [], durationSec = 0, memory = [] }) {
  const dur = Math.max(1, Number(durationSec) || Math.max(1, ...clips.map(c => Number(c.end_sec || 0))));
  const baseVals = clips.map(c => Number(c.base_score ?? c.score ?? 55));
  const minBase = baseVals.length ? Math.min(...baseVals) : 70;
  const maxBase = baseVals.length ? Math.max(...baseVals) : 95;
  const rankById = computeBucketRanks(clips, dur);

  const rows = clips.map(c => {
    const key = c.id || `${c.start_sec}:${c.end_sec}`;
    const cur = scoreClipWithMemory({ baseScore: c.base_score ?? c.score, tags: c.tags, hook: c.hook, memory });
    const cal = scoreClipCalibrated({
      baseScore: c.base_score ?? c.score, tags: c.tags, hook: c.hook, memory,
      bucketRank: rankById.get(key) || 0, minObservedBase: minBase, maxObservedBase: maxBase, sampleCount: clips.length,
    });
    return { ...c, currentScore: cur.score, calibratedScore: cal.score, delta: cal.score - cur.score, feedbackBoost: cal.feedback_boost };
  });

  return { current: summarizeScores(rows, 'currentScore', dur), calibrated: summarizeScores(rows, 'calibratedScore', dur), rows };
}
