import { scoreWindowMultimodalAlignment } from '../pipeline/signals.js';
import { scoreBatchCalibrated } from './calibration.js';
import { ALLOWED_TAGS, buildHookFromText, inferTagsFromText, normalizeHookText } from './memory.js';
import {
  buildExcerptForWindow,
  computeClipWindowBounds,
  dedupeRankedWindows,
  fmtTime,
} from './transcript.js';
import { snapBoundariesToSegments } from './word-snap.js';

export function selectClipsHeuristicFallback({
  segments,
  durationSec,
  preset,
  targetCount,
  memory,
  audioPeaks = [],
  excludedIntervals = [],
  allowNearDuplicates = true,
  allowSparseBackfill = true,
  multimodalProfile = null,
  windowStartSec = 0,
  windowEndSec = null,
}) {
  const dur = Math.max(2, Number(durationSec) || 30);
  const winStart = Math.max(0, Number(windowStartSec) || 0);
  const winEnd = windowEndSec == null ? dur : Math.min(dur, Math.max(winStart + 2, Number(windowEndSec)));
  const winDur = Math.max(2, winEnd - winStart);
  const count = Math.max(1, Math.min(200, Number(targetCount) || 3));
  const divisor = Math.max(2, Math.min(count, Math.floor(winDur / 4) || 2));
  const desiredClipLen = winDur < 45 ? Math.min(winDur, Math.max(2, Math.floor(winDur / divisor) || 4)) : 28;
  const minClipLen = Math.min(winDur, winDur < 30 ? Math.max(2, Math.floor(winDur / divisor)) : 12);

  const inWindowSegs = (segments || []).filter(s => {
    const ss = Number(s.start_sec ?? s.start ?? 0);
    const se = Number(s.end_sec ?? s.end ?? ss);
    return se >= winStart && ss <= winEnd;
  });

  const windows = [];

  // Prefer peak-anchored multimodal hotspots (Setup -> Climax -> Payoff) when available.
  if (multimodalProfile?.hotspots?.length) {
    for (const h of multimodalProfile.hotspots) {
      if (h.peak_sec < winStart || h.peak_sec > winEnd) continue;
      const start = Math.max(winStart, h.start_sec);
      const end = Math.min(winEnd, h.end_sec);
      if (end - start < Math.min(3, minClipLen)) continue;
      const joined = buildExcerptForWindow(inWindowSegs, start, end, 300);
      const tags = inferTagsFromText(joined, preset);
      const hook = buildHookFromText(joined, preset);
      const signalNote = h.reasons.length ? h.reasons.join(' · ') : 'Transcript/signal climax';
      windows.push({
        start_sec: start,
        end_sec: end,
        hook,
        caption: `${hook}\n\n${joined.slice(0, 140)}`,
        tags,
        rationale: `${signalNote} (peak @ ${fmtTime(h.peak_sec)}).`,
        thumbnail_concept: `Vertical frame capturing climax at ${fmtTime(h.peak_sec)}`,
        base_score: h.peak_score,
      });
    }
  }

  const strongHotspots = (multimodalProfile?.hotspots || []).filter(h => h.signal_count >= 1 && h.peak_score >= 60);

  for (let i = 0; i < inWindowSegs.length; i++) {
    let start = Math.max(winStart, Number(inWindowSegs[i].start_sec ?? inWindowSegs[i].start ?? winStart));
    // Skip starting a redundant sliding window inside the middle/tail of an already-captured multimodal hotspot.
    if (strongHotspots.some(h => start >= h.start_sec + 1.0 && start <= h.end_sec - 1.0)) continue;
    let end = Number(inWindowSegs[i].end_sec ?? inWindowSegs[i].end ?? start + minClipLen);
    const texts = [inWindowSegs[i].text];
    let j = i + 1;
    while (j < inWindowSegs.length && (end - start) < desiredClipLen) {
      const nextEnd = Math.min(winEnd, Number(inWindowSegs[j].end_sec ?? inWindowSegs[j].end ?? end));
      if (nextEnd - start > 55) break;
      end = nextEnd;
      texts.push(inWindowSegs[j].text);
      j++;
    }
    if (end - start < minClipLen) end = Math.min(winEnd, start + minClipLen);
    if (end - start < minClipLen && start > winStart) start = Math.max(winStart, end - minClipLen);

    const joined = texts.join(' ').trim();
    const tags = inferTagsFromText(joined, preset);
    const wordRate = joined.split(/\s+/).filter(Boolean).length / Math.max(1, end - start);
    const peakBoost = audioPeaks.some(p => p >= start && p <= end) ? 8 : 0;
    const align = scoreWindowMultimodalAlignment(multimodalProfile, start, end);
    const baseScore = Math.max(
      32,
      Math.min(88, Math.round(46 + Math.min(16, wordRate * 5) + peakBoost + (joined.includes('!') || joined.includes('?') ? 5 : 0) + align.bonus))
    );
    const hook = buildHookFromText(joined, preset);
    const signalStr = align.reasons.length ? `${align.reasons.join(' · ')} · ` : '';
    windows.push({
      start_sec: start,
      end_sec: end,
      hook,
      caption: `${hook}\n\n${joined.slice(0, 140)}`,
      tags,
      rationale: `${signalStr}Transcript cadence (${wordRate.toFixed(1)} w/s) matching [${tags.join(', ')}].`,
      thumbnail_concept: `Vertical frame with bold hook "${hook}"`,
      base_score: baseScore,
    });
  }

  // Only pad sparse uniform slices in fixed mode, never in strict all_best mode.
  const needed = count + (excludedIntervals?.length || 0);
  if (allowSparseBackfill && windows.length < needed) {
    const totalSlots = Math.min(200, Math.max(count, needed));
    const step = Math.max(1, winDur / totalSlots);
    for (let k = 0; k < totalSlots; k++) {
      const start = Math.min(Math.max(winStart, winEnd - minClipLen), Number((winStart + k * step).toFixed(2)));
      const end = Math.min(winEnd, Number((start + Math.max(minClipLen, Math.min(desiredClipLen, step))).toFixed(2)));
      const overlappingText = inWindowSegs
        .filter(s => Number(s.end_sec ?? s.end) >= start && Number(s.start_sec ?? s.start) <= end)
        .map(s => s.text)
        .join(' ')
        .trim();
      const tags = inferTagsFromText(overlappingText, preset);
      const hook = buildHookFromText(overlappingText || `Highlight ${k + 1}`, preset);
      windows.push({
        start_sec: start,
        end_sec: end,
        hook,
        caption: overlappingText ? `${hook}\n\n${overlappingText.slice(0, 140)}` : `${hook}\n\n#shorts`,
        tags,
        rationale: overlappingText
          ? `Transcript window ${fmtTime(start)}-${fmtTime(end)} scored with Hermes tag weights [${tags.join(', ')}].`
          : `Segment ${fmtTime(start)}-${fmtTime(end)} sampled from source timeline (sparse speech).`,
        thumbnail_concept: `Vertical 9:16 keyframe at ${fmtTime(start)} with hook "${hook}"`,
        base_score: 54 + Math.max(0, 8 - (k % 6) * 2),
      });
    }
  }

  const minGap = winDur < 40 ? 1.5 : 8;
  const scored = scoreBatchCalibrated(windows, dur, memory);

  return dedupeRankedWindows(scored, { count, minGap, allowNearDuplicates, excludedIntervals, durationSec: dur });
}

export function normalizeCandidates({
  rawCandidates,
  durationSec,
  targetCount,
  segments,
  memory,
  preset,
  excludedIntervals = [],
  minScore = 0,
  allowNearDuplicates = true,
  multimodalProfile = null,
  maxLenOverride = null,
}) {
  const { dur, count, minLen, maxLen: baseMax } = computeClipWindowBounds({ durationSec, targetCount, isAllBest: minScore > 0 });
  const maxLen = maxLenOverride ?? baseMax;
  const words = null;

  const cleaned = [];
  for (const item of rawCandidates || []) {
    let start = Number(item.start_sec);
    let end = Number(item.end_sec);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

    start = Math.max(0, Math.min(Math.max(0, dur - minLen), start));
    end = Math.min(dur, Math.max(start + minLen, end));
    if (end - start > maxLen) end = start + maxLen;

    const snapped = snapBoundariesToSegments(start, end, { dur, minLen, maxLen, segments, words });
    start = snapped.start;
    end = snapped.end;

    const tags = (Array.isArray(item.tags) ? item.tags : [])
      .map(t => String(t).trim().toLowerCase().replace(/\s+/g, '_'))
      .filter(t => ALLOWED_TAGS.includes(t));
    if (tags.length === 0) tags.push(...inferTagsFromText(item.hook || item.rationale || '', preset));

    const hook = normalizeHookText(item.hook || '') || buildHookFromText(item.caption || '', preset);
    const caption = String(item.caption || '').trim() || `${hook}\n\n#shorts`;
    const baseRationale = String(item.rationale || '').trim() || 'Selected by Hermes Agent from transcript & peak context.';
    const thumbnail_concept = String(item.thumbnail_concept || '').trim() || `9:16 frame with bold caption "${hook}"`;

    // Align base score directly with multimodal peak evidence without pre-compressing upper tail.
    const align = scoreWindowMultimodalAlignment(multimodalProfile, start, end);
    const rawBase = Number.isFinite(Number(item.base_score)) ? Number(item.base_score) : 64;
    const adjustedBase = Math.max(20, Math.min(97, Math.round(rawBase + align.bonus)));
    const signalPrefix = align.reasons.length && !baseRationale.includes(align.reasons[0])
      ? `[${align.reasons.join(' · ')}] `
      : '';

    const excerpt = String(item.excerpt || '').trim() || buildExcerptForWindow(segments, start, end);
    cleaned.push({
      start_sec: Number(start.toFixed(2)),
      end_sec: Number(end.toFixed(2)),
      duration_sec: Number((end - start).toFixed(2)),
      start_label: fmtTime(start),
      end_label: fmtTime(end),
      hook,
      caption,
      excerpt,
      rationale: `${signalPrefix}${baseRationale}`,
      tags: tags.slice(0, 3),
      thumbnail_concept,
      base_score: adjustedBase,
    });
  }

  const minGap = dur < 40 ? 1.2 : 6;
  const calibrated = scoreBatchCalibrated(cleaned, dur, memory);
  const distinct = dedupeRankedWindows(calibrated, { count, minGap, allowNearDuplicates, excludedIntervals, durationSec: dur });
  const minScoreFloor = Number(minScore) || 0;
  return minScoreFloor > 0 ? distinct.filter(c => c.score >= minScoreFloor) : distinct;
}
