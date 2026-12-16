export function fmtTime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`;
}

/** True when two windows overlap by more than 40% of the shorter one (or starts are within minGap). */
export function windowsTooClose(a, b, minGap) {
  if (Math.abs(Number(a.start_sec) - Number(b.start_sec)) < minGap) return true;
  const overlap = Math.min(Number(a.end_sec), Number(b.end_sec)) - Math.max(Number(a.start_sec), Number(b.start_sec));
  if (overlap <= 0) return false;
  const shorter = Math.min(Number(a.end_sec) - Number(a.start_sec), Number(b.end_sec) - Number(b.start_sec));
  return shorter > 0 && overlap / shorter > 0.4;
}

export function getTimelineBucketCount(durationSec) {
  const dur = Math.max(1, Number(durationSec) || 0);
  return dur > 1200 ? Math.min(12, Math.max(4, Math.round(dur / 1800))) : 4;
}

export function timelineBucketIndex(startSec, endSec, durationSec, bucketCount) {
  const dur = Math.max(1, Number(durationSec) || 1);
  const mid = (Number(startSec || 0) + Number(endSec || 0)) * 0.5;
  return Math.min(bucketCount - 1, Math.max(0, Math.floor((mid / dur) * bucketCount)));
}

export function computeClipWindowBounds({ durationSec, targetCount = 4, isAllBest = false }) {
  const dur = Math.max(2, Number(durationSec) || 30);
  const count = Math.max(1, Math.min(200, Number(targetCount) || 3));
  const divisor = Math.max(2, Math.min(count, Math.floor(dur / 4) || 2));
  const minLen = Math.min(dur, dur < 30 ? Math.max(2, Math.floor((dur * 0.78) / divisor)) : 10);
  const maxLen = (!isAllBest && count > 1 && dur < 45)
    ? Math.max(minLen + 1, Math.min(58, Math.floor((dur * 0.85) / Math.min(count, 2))))
    : Math.min(58, dur);
  return { dur, count, minLen, maxLen };
}

function overlapsExcludedIntervals(cand, excludedIntervals = [], minGap = 6) {
  return (excludedIntervals || []).some(ex => windowsTooClose(cand, ex, minGap));
}

/**
 * Select distinct non-overlapping windows sorted best-first, stratifying long streams cleanly across buckets.
 */
/** True when two windows overlap or share >72% key tokens within 180s (avoids repetitive back-to-back topics). */
function hooksTooSimilar(a, b) {
  if (Math.abs(Number(a.start_sec) - Number(b.start_sec)) > 180) return false;
  const tok = item => new Set(
    `${item.hook || ''} ${item.excerpt || ''}`.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length >= 3)
  );
  const ta = tok(a);
  const tb = tok(b);
  if (ta.size < 4 || tb.size < 4) return false;
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter++;
  const union = ta.size + tb.size - inter;
  return union > 0 && inter / union >= 0.72;
}

export function dedupeRankedWindows(candidates, { count, minGap, allowNearDuplicates = false, excludedIntervals = [], durationSec = 0 }) {
  const available = (candidates || []).filter(c => !overlapsExcludedIntervals(c, excludedIntervals, minGap));
  available.sort((a, b) => b.score - a.score);
  const conflicts = (pickedList, cand) => pickedList.some(p => windowsTooClose(p, cand, minGap) || (!allowNearDuplicates && hooksTooSimilar(p, cand)));

  const picked = [];
  if (durationSec > 1200 && count >= 12 && available.length > 0) {
    const bucketCount = getTimelineBucketCount(durationSec);
    const bucketBest = new Map();
    for (const cand of available) {
      const b = timelineBucketIndex(cand.start_sec, cand.end_sec, durationSec, bucketCount);
      if (!bucketBest.has(b) && !conflicts(picked, cand)) {
        bucketBest.set(b, cand);
        picked.push(cand);
        if (picked.length >= count) break;
      }
    }
  }

  for (const cand of available) {
    if (picked.length >= count) break;
    if (!picked.includes(cand) && !conflicts(picked, cand)) {
      picked.push(cand);
    }
  }
  if (allowNearDuplicates && (!excludedIntervals || excludedIntervals.length === 0)) {
    for (const cand of available) {
      if (picked.length >= count) break;
      if (!picked.includes(cand)) picked.push(cand);
    }
  }
  return picked.sort((a, b) => b.score - a.score);
}

export function buildExcerptForWindow(segments, startSec, endSec, maxChars = 420) {
  const s0 = Number(startSec) || 0;
  const e0 = Number(endSec) || s0;
  const parts = [];
  for (const seg of segments || []) {
    const ss = Number(seg.start_sec ?? seg.start ?? 0);
    const se = Number(seg.end_sec ?? seg.end ?? ss);
    if (se >= s0 && ss <= e0) {
      const txt = String(seg.text || '').trim();
      if (txt) parts.push(txt);
    }
  }
  const joined = parts.join(' ').replace(/\s+/g, ' ').trim();
  if (!joined || joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars - 1).trim()}…`;
}

export function chunkTranscriptIntoChapters(segments, durationSec, { chapterSec = 720, overlapSec = 45 } = {}) {
  const dur = Math.max(2, Number(durationSec) || 30);
  const segs = Array.isArray(segments) ? segments : [];
  if (dur <= chapterSec || (segs.length <= 150 && dur <= chapterSec * 1.25)) {
    return [{ index: 0, startSec: 0, endSec: dur, segments: segs }];
  }

  const safeChapter = Math.max(60, Number(chapterSec) || 720);
  const safeOverlap = Math.min(safeChapter * 0.4, Math.max(0, Number(overlapSec) || 0));
  const step = Math.max(30, safeChapter - safeOverlap);
  const chapters = [];

  for (let start = 0, idx = 0; start < dur; start += step, idx++) {
    const end = Math.min(dur, start + safeChapter);
    const chSegs = segs.filter(s => {
      const ss = Number(s.start_sec ?? s.start ?? 0);
      const se = Number(s.end_sec ?? s.end ?? ss);
      return se >= start && ss <= end;
    });
    if (end - start < 15 && chapters.length > 0 && chSegs.length === 0) break;
    chapters.push({
      index: idx,
      startSec: Number(start.toFixed(2)),
      endSec: Number(end.toFixed(2)),
      segments: chSegs,
    });
    if (end >= dur) break;
  }

  return chapters.length > 0 ? chapters : [{ index: 0, startSec: 0, endSec: dur, segments: segs }];
}

function annotateBlockSignals(block, multimodalProfile) {
  if (!multimodalProfile?.perSec?.length) return block;
  const lo = Math.max(0, Math.floor(block.start));
  const hi = Math.min(multimodalProfile.perSec.length - 1, Math.ceil(block.end));
  const slice = multimodalProfile.perSec.slice(lo, hi + 1);
  if (slice.length === 0) return block;

  const maxAudioZ = Math.max(-2, ...slice.map(x => x.audioZ));
  const maxVisualZ = Math.max(-2, ...slice.map(x => x.visualZ));
  const hasSceneCut = slice.some(x => x.sceneScore >= 8);
  const maxWps = Math.max(0, ...slice.map(x => x.wps));
  const hasPause = slice.some(x => x.pauseBefore);
  const maxHeat = Math.max(0, ...slice.map(x => x.heatmap));

  const badges = [];
  if (maxAudioZ >= 1.5) badges.push(`AUDIO +${maxAudioZ.toFixed(1)}σ`);
  if (hasSceneCut || maxVisualZ >= 1.5) badges.push('VISUAL BURST');
  if (maxWps >= 3.2) badges.push(`FAST ${maxWps.toFixed(1)}wps`);
  if (hasPause) badges.push('PAUSE->BURST');
  if (maxHeat >= 0.6) badges.push(`HEATMAP ${Math.round(maxHeat * 100)}%`);

  return badges.length > 0 ? { ...block, signals: badges } : block;
}

export function buildTranscriptPreviewForHermes(segments, audioPeaks = [], maxItems = 150, multimodalProfile = null) {
  const norm = (segments || []).map(s => ({
    start: Number((s.start_sec ?? s.start ?? 0).toFixed(2)),
    end: Number((s.end_sec ?? s.end ?? 0).toFixed(2)),
    text: String(s.text || '').trim(),
  })).filter(s => s.text);

  if (norm.length <= maxItems) {
    return norm.map(b => annotateBlockSignals(b, multimodalProfile));
  }

  // Group segments into ~22s conversational blocks across the full stream duration
  const blocks = [];
  let cur = null;
  for (const seg of norm) {
    if (!cur || (seg.end - cur.start) > 22 || cur.text.length > 260) {
      if (cur) blocks.push(cur);
      cur = { start: seg.start, end: seg.end, text: seg.text };
    } else {
      cur.end = seg.end;
      cur.text = `${cur.text} ${seg.text}`;
    }
  }
  if (cur) blocks.push(cur);

  if (blocks.length <= maxItems) {
    return blocks.map(b => annotateBlockSignals(b, multimodalProfile));
  }

  const peakIndices = new Set();
  for (const peak of audioPeaks) {
    const idx = blocks.findIndex(b => peak >= b.start - 2 && peak <= b.end + 2);
    if (idx !== -1) peakIndices.add(idx);
  }
  if (multimodalProfile?.hotspots) {
    for (const h of multimodalProfile.hotspots) {
      const idx = blocks.findIndex(b => h.peak_sec >= b.start - 2 && h.peak_sec <= b.end + 2);
      if (idx !== -1) peakIndices.add(idx);
    }
  }

  const chosen = new Set(peakIndices);
  const step = blocks.length / maxItems;
  for (let i = 0; i < maxItems && chosen.size < maxItems; i++) {
    chosen.add(Math.min(blocks.length - 1, Math.floor(i * step)));
  }

  return [...chosen]
    .sort((a, b) => a - b)
    .map(idx => annotateBlockSignals(blocks[idx], multimodalProfile));
}
