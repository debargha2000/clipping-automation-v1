import { gridSearchWeights } from './weight-search.js';

export { gridSearchWeights };

export function normalizeWords(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeWords(text) {
  const normalized = normalizeWords(text);
  return normalized ? normalized.split(' ') : [];
}

function editDistanceWithOps(refTokens, hypTokens) {
  const rows = refTokens.length;
  const cols = hypTokens.length;
  const dp = Array.from({ length: rows + 1 }, () => new Array(cols + 1).fill(0));
  for (let i = 0; i <= rows; i++) dp[i][0] = i;
  for (let j = 0; j <= cols; j++) dp[0][j] = j;
  for (let i = 1; i <= rows; i++) {
    for (let j = 1; j <= cols; j++) {
      const cost = refTokens[i - 1] === hypTokens[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
    }
  }

  let substitutions = 0;
  let deletions = 0;
  let insertions = 0;
  let i = rows;
  let j = cols;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && refTokens[i - 1] === hypTokens[j - 1] && dp[i][j] === dp[i - 1][j - 1]) {
      i--; j--;
    } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
      substitutions++; i--; j--;
    } else if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
      deletions++; i--;
    } else if (j > 0 && dp[i][j] === dp[i][j - 1] + 1) {
      insertions++; j--;
    } else if (i > 0 && j > 0) {
      substitutions++; i--; j--;
    } else if (i > 0) {
      deletions++; i--;
    } else {
      insertions++; j--;
    }
  }
  return { distance: dp[rows][cols], substitutions, deletions, insertions };
}

export function wordErrorRate(referenceText, hypothesisText) {
  const refTokens = tokenizeWords(referenceText);
  const hypTokens = tokenizeWords(hypothesisText);
  if (refTokens.length === 0) return { wer: null, refWords: 0, hypWords: hypTokens.length, substitutions: 0, deletions: 0, insertions: hypTokens.length };
  const { distance, substitutions, deletions, insertions } = editDistanceWithOps(refTokens, hypTokens);
  return {
    wer: Number((distance / refTokens.length).toFixed(4)),
    refWords: refTokens.length,
    hypWords: hypTokens.length,
    substitutions,
    deletions,
    insertions,
  };
}

export function characterErrorRate(referenceText, hypothesisText) {
  const ref = String(referenceText || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const hyp = String(hypothesisText || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (ref.length === 0) return { cer: null, refChars: 0, hypChars: hyp.length, edits: hyp.length };
  const { distance } = editDistanceWithOps([...ref], [...hyp]);
  return { cer: Number((distance / ref.length).toFixed(4)), refChars: ref.length, hypChars: hyp.length, edits: distance };
}

export function wordTimingQuality(words = []) {
  const list = (words || []).filter(w => Number.isFinite(Number(w?.start)) && Number.isFinite(Number(w?.end)));
  let outOfOrder = 0;
  let overlaps = 0;
  let invalid = 0;
  let durationSum = 0;
  for (let i = 0; i < list.length; i++) {
    const start = Number(list[i].start);
    const end = Number(list[i].end);
    if (end <= start) invalid++;
    else durationSum += end - start;
    if (i > 0) {
      const prev = list[i - 1];
      if (start < Number(prev.start)) outOfOrder++;
      if (start < Number(prev.end)) overlaps++;
    }
  }
  return {
    count: list.length,
    outOfOrder,
    overlaps,
    invalid,
    meanDurationSec: list.length > 0 ? Number((durationSum / list.length).toFixed(4)) : null,
  };
}

function windowBounds(win) {
  return {
    start: Number(win?.start_sec ?? win?.start ?? 0),
    end: Number(win?.end_sec ?? win?.end ?? 0),
  };
}

export function windowIoU(a, b) {
  const wa = windowBounds(a);
  const wb = windowBounds(b);
  const interStart = Math.max(wa.start, wb.start);
  const interEnd = Math.min(wa.end, wb.end);
  const intersection = Math.max(0, interEnd - interStart);
  const union = Math.max(wa.end - wa.start, 0) + Math.max(wb.end - wb.start, 0) - intersection;
  return union > 0 ? Number((intersection / union).toFixed(4)) : 0;
}

export function evaluateWindows(goldenWindows = [], predictedWindows = [], { iouThreshold = 0.5 } = {}) {
  const pairs = [];
  for (let gi = 0; gi < goldenWindows.length; gi++) {
    for (let pi = 0; pi < predictedWindows.length; pi++) {
      const iou = windowIoU(goldenWindows[gi], predictedWindows[pi]);
      if (iou >= iouThreshold) pairs.push({ gi, pi, iou });
    }
  }
  pairs.sort((a, b) => b.iou - a.iou);
  const usedGolden = new Set();
  const usedPredicted = new Set();
  const matches = [];
  for (const pair of pairs) {
    if (usedGolden.has(pair.gi) || usedPredicted.has(pair.pi)) continue;
    usedGolden.add(pair.gi);
    usedPredicted.add(pair.pi);
    const golden = windowBounds(goldenWindows[pair.gi]);
    const predicted = windowBounds(predictedWindows[pair.pi]);
    matches.push({
      iou: pair.iou,
      startErrorSec: Number(Math.abs(predicted.start - golden.start).toFixed(3)),
      endErrorSec: Number(Math.abs(predicted.end - golden.end).toFixed(3)),
    });
  }
  const truePositives = matches.length;
  const precision = predictedWindows.length > 0 ? truePositives / predictedWindows.length : 0;
  const recall = goldenWindows.length > 0 ? truePositives / goldenWindows.length : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const mean = values => (values.length > 0 ? Number((values.reduce((s, v) => s + v, 0) / values.length).toFixed(3)) : null);
  return {
    goldenCount: goldenWindows.length,
    predictedCount: predictedWindows.length,
    truePositives,
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
    meanIou: mean(matches.map(m => m.iou)),
    meanStartErrorSec: mean(matches.map(m => m.startErrorSec)),
    meanEndErrorSec: mean(matches.map(m => m.endErrorSec)),
    matches,
  };
}

export function summarizeCalibrationRows(rows = [], { bucketSize = 10, groupKey = 'group' } = {}) {
  const valid = (rows || []).filter(r => {
    const label = r?.label;
    return Number.isFinite(Number(r?.score)) && (label === 0 || label === 1 || label === true || label === false);
  }).map(r => ({ score: Number(r.score), label: r.label === true ? 1 : r.label === false ? 0 : Number(r.label), group: r[groupKey] ?? r.preset ?? null }));

  const overall = calibrationBuckets(valid, { bucketSize });
  const groups = {};
  for (const row of valid) {
    const key = row.group == null || row.group === '' ? '(none)' : String(row.group);
    if (!groups[key]) groups[key] = [];
    groups[key].push(row);
  }
  const byGroup = {};
  for (const [key, groupRows] of Object.entries(groups)) {
    const summary = calibrationBuckets(groupRows, { bucketSize });
    byGroup[key] = {
      samples: groupRows.length,
      approvalRate: Number((groupRows.reduce((s, r) => s + r.label, 0) / groupRows.length).toFixed(4)),
      expectedCalibrationError: summary.expectedCalibrationError,
      buckets: summary.buckets,
    };
  }
  return {
    samples: valid.length,
    approvalRate: valid.length > 0 ? Number((valid.reduce((s, r) => s + r.label, 0) / valid.length).toFixed(4)) : null,
    expectedCalibrationError: overall.expectedCalibrationError,
    buckets: overall.buckets,
    byGroup,
  };
}

export function calibrationBuckets(rows = [], { bucketSize = 10, maxScore = 100 } = {}) {
  const valid = (rows || []).filter(r => Number.isFinite(Number(r?.score)));
  const buckets = [];
  for (let start = 0; start < maxScore; start += bucketSize) {
    const inBucket = valid.filter(r => Number(r.score) >= start && Number(r.score) < start + bucketSize);
    if (inBucket.length === 0) continue;
    const positives = inBucket.filter(r => r.label === true || r.label === 1 || r.label === '1').length;
    buckets.push({
      range: `${start}-${start + bucketSize}`,
      count: inBucket.length,
      positiveRate: Number((positives / inBucket.length).toFixed(4)),
      meanScore: Number((inBucket.reduce((s, r) => s + Number(r.score), 0) / inBucket.length).toFixed(2)),
    });
  }
  const ece = valid.length > 0
    ? buckets.reduce((sum, b) => sum + (b.count / valid.length) * Math.abs(b.positiveRate - b.meanScore / 100), 0)
    : null;
  return { buckets, expectedCalibrationError: ece == null ? null : Number(ece.toFixed(4)), samples: valid.length };
}
