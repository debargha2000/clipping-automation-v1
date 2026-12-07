/**
 * Word-level boundary snapping so Shorts begin at clean sentence/clause openings
 * and terminate right after complete spoken thoughts instead of mid-word cuts.
 */
export function extractSortedWords(segments) {
  const words = [];
  for (const s of segments || []) {
    if (!Array.isArray(s.words)) continue;
    for (const w of s.words) {
      const ws = Number(w.start);
      const we = Number(w.end);
      const txt = String(w.word || '').trim();
      if (Number.isFinite(ws) && Number.isFinite(we) && txt) {
        words.push({ start: ws, end: Math.max(ws + 0.04, we), word: txt });
      }
    }
  }
  words.sort((a, b) => a.start - b.start);
  return words;
}

export function snapBoundsToWords({ start, end, dur, minLen = 8, maxLen = 58, segments, words = null }) {
  const wordList = words || extractSortedWords(segments);
  if (wordList.length === 0) return null;

  // Scale snap search window to clip length so short clips don't pull across neighbor splits.
  const rawSpan = Math.max(2, end - start);
  const snapStartBack = Math.min(2.4, Math.max(0.5, rawSpan * 0.14));
  const snapStartFwd = Math.min(2.2, Math.max(0.5, rawSpan * 0.13));
  const snapEndBack = Math.min(2.4, Math.max(0.5, rawSpan * 0.14));
  const snapEndFwd = Math.min(2.6, Math.max(0.5, rawSpan * 0.15));

  // 1. Snap start to clean sentence opening or speech pause.
  let bestStart = start;
  let bestStartScore = Infinity;
  const startLo = Math.max(0, start - snapStartBack);
  const startHi = Math.min(dur - minLen, start + snapStartFwd);

  for (let i = 0; i < wordList.length; i++) {
    const w = wordList[i];
    if (w.start < startLo || w.start > startHi) continue;
    const prev = i > 0 ? wordList[i - 1] : null;
    const gap = prev ? w.start - prev.end : 1.0;
    const afterSentenceEnd = !prev || /[.!?]["')\]]*$/.test(prev.word);
    const pauseBonus = gap >= 0.35 ? 1.8 : gap >= 0.2 ? 0.8 : 0;
    const sentenceBonus = afterSentenceEnd ? 2.6 : 0;
    const fillerPenalty = !afterSentenceEnd && /^(and|but|so|or|because|then|um|uh)[,.:;]*$/i.test(w.word) ? 0.85 : 0;
    const score = Math.abs(w.start - start) - sentenceBonus - pauseBonus + fillerPenalty;
    if (score < bestStartScore) {
      bestStartScore = score;
      bestStart = Math.max(0, w.start - 0.14);
    }
  }

  // 2. Snap end to nearest sentence-ending punctuation or breath pause within valid clip length.
  const endLo = Math.max(bestStart + minLen, end - snapEndBack);
  const endHi = Math.min(dur, bestStart + maxLen, end + snapEndFwd);
  let bestEnd = Math.min(dur, Math.max(bestStart + minLen, end));
  if (bestEnd - bestStart > maxLen) bestEnd = bestStart + maxLen;

  let bestEndScore = Infinity;
  for (let i = 0; i < wordList.length; i++) {
    const w = wordList[i];
    const candidateEnd = Math.min(dur, w.end + 0.24);
    if (candidateEnd < endLo || candidateEnd > endHi) continue;
    const next = i + 1 < wordList.length ? wordList[i + 1] : null;
    const gap = next ? next.start - w.end : 1.0;
    const isTerminalPunct = /[.!?]["')\]]*$/.test(w.word);
    const isClausePunct = /[,;:]["')\]]*$/.test(w.word);
    const punctBonus = isTerminalPunct ? 3.2 : isClausePunct ? 1.2 : 0;
    const pauseBonus = gap >= 0.3 ? 1.6 : gap >= 0.18 ? 0.6 : 0;
    const score = Math.abs(candidateEnd - end) - punctBonus - pauseBonus;
    if (score < bestEndScore) {
      bestEndScore = score;
      bestEnd = candidateEnd;
    }
  }

  if (bestEnd - bestStart < minLen) {
    bestEnd = Math.min(dur, bestStart + minLen);
    if (bestEnd - bestStart < minLen) bestStart = Math.max(0, bestEnd - minLen);
  }
  if (bestEnd - bestStart > maxLen) bestEnd = bestStart + maxLen;

  return {
    start: Number(bestStart.toFixed(2)),
    end: Number(bestEnd.toFixed(2)),
  };
}

export function snapBoundariesToSegments(start, end, { dur, minLen, maxLen, segments, words }) {
  const wordSnapped = snapBoundsToWords({ start, end, dur, minLen, maxLen, segments, words });
  if (wordSnapped) return wordSnapped;
  if (!segments || segments.length === 0) return { start, end };
  let nextStart = start;
  let nextEnd = end;

  let nearestStart = null;
  let nearestStartDist = Infinity;
  let nearestEnd = null;
  let nearestEndDist = Infinity;

  for (const s of segments) {
    const sv = Number(s.start_sec ?? s.start);
    const ds = Math.abs(sv - nextStart);
    if (ds <= 2.5 && ds < nearestStartDist) { nearestStart = sv; nearestStartDist = ds; }
    const ev = Number(s.end_sec ?? s.end);
    const de = Math.abs(ev - nextEnd);
    if (de <= 2.5 && de < nearestEndDist) { nearestEnd = ev; nearestEndDist = de; }
  }

  if (nearestStart !== null) {
    const sVal = Math.max(0, nearestStart - 0.15);
    if (nextEnd - sVal >= minLen) nextStart = sVal;
  }
  if (nearestEnd !== null) {
    const eVal = Math.min(dur, nearestEnd + 0.25);
    if (eVal - nextStart >= minLen && eVal - nextStart <= maxLen) nextEnd = eVal;
  }
  return { start: nextStart, end: nextEnd };
}
