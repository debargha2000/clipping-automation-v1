import type { Clip } from '../types/domain';

export type ClipStatsSummary = {
  approved: number;
  rejected: number;
  rendered: number;
  failed: number;
  unrendered: number;
  unrenderedApproved: number;
  batchIndices: number[];
  minScore: number;
  maxScore: number;
  medianScore: number;
  scoreSpread: number;
  bucketTotal: number;
  bucketHits: number;
};

export function computeClipStats(clips: Clip[], durationSec: number | null | undefined): ClipStatsSummary {
  let approved = 0;
  let rejected = 0;
  let rendered = 0;
  let failed = 0;
  let unrendered = 0;
  let unrenderedApproved = 0;
  const batches = new Set<number>();
  const scores: number[] = [];

  const dur = Math.max(1, Number(durationSec || 0));
  const bucketTotal = dur > 1200 ? Math.min(12, Math.max(4, Math.round(dur / 1800))) : 4;
  const bucketSet = new Set<number>();

  for (const c of clips) {
    if (c.status === 'approved') approved += 1;
    else if (c.status === 'rejected') rejected += 1;

    const isUnrendered = c.render_status === 'not_rendered' || c.render_status === 'failed';
    if (c.render_status === 'rendered') rendered += 1;
    if (c.render_status === 'failed') failed += 1;
    if (isUnrendered) {
      unrendered += 1;
      if (c.status === 'approved') unrenderedApproved += 1;
    }

    batches.add(c.batch_index || 1);
    scores.push(c.score);
    const mid = (c.start_sec + c.end_sec) * 0.5;
    bucketSet.add(Math.min(bucketTotal - 1, Math.max(0, Math.floor((mid / dur) * bucketTotal))));
  }

  scores.sort((a, b) => a - b);
  const minScore = scores[0] ?? 0;
  const maxScore = scores[scores.length - 1] ?? 0;
  const medianScore = scores[Math.floor(scores.length / 2)] ?? 0;

  return {
    approved,
    rejected,
    rendered,
    failed,
    unrendered,
    unrenderedApproved,
    batchIndices: [...batches].sort((a, b) => a - b),
    minScore,
    maxScore,
    medianScore,
    scoreSpread: maxScore - minScore,
    bucketTotal,
    bucketHits: bucketSet.size,
  };
}

export function areTrimBoundsDirty(
  clip: Pick<Clip, 'start_sec' | 'end_sec'>,
  startSec: number | undefined,
  endSec: number | undefined
): boolean {
  if (startSec == null || endSec == null) return false;
  return Math.abs(startSec - clip.start_sec) > 0.01 || Math.abs(endSec - clip.end_sec) > 0.01;
}
