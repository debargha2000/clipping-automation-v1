import { snapBoundsToWords } from '../../hermes/word-snap.js';

const EXCITEMENT_RE = /\b(wait|what|no way|oh my god|omg|bro|crazy|insane|unbelievable|actually|secret|honestly|never|always|clutch|how|why|look|laugh|haha|lmao)\b/gi;

export function collectSpeechTimeline(segments, totalSecs) {
  const wps = new Array(totalSecs).fill(0);
  const pauseBefore = new Array(totalSecs).fill(0);
  const lexical = new Array(totalSecs).fill(0);

  const sortedSegs = [...(segments || [])]
    .map(s => ({
      start: Math.max(0, Number(s.start_sec ?? s.start ?? 0)),
      end: Math.max(0, Number(s.end_sec ?? s.end ?? 0)),
      text: String(s.text || ''),
      words: Array.isArray(s.words) ? s.words : [],
    }))
    .sort((a, b) => a.start - b.start);

  for (let i = 0; i < sortedSegs.length; i++) {
    const seg = sortedSegs[i];
    if (i > 0) {
      const gap = seg.start - sortedSegs[i - 1].end;
      if (gap >= 0.55 && gap <= 6.0) {
        const idx = Math.min(totalSecs - 1, Math.max(0, Math.floor(seg.start)));
        pauseBefore[idx] = Math.max(pauseBefore[idx], Math.min(2, gap / 1.2));
      }
    }

    const qCount = (seg.text.match(/[!?]+/g) || []).length;
    const markerCount = (seg.text.match(EXCITEMENT_RE) || []).length;
    const segLex = Math.min(3.5, markerCount * 0.8 + qCount * 0.7);

    const s0 = Math.max(0, Math.floor(seg.start));
    const s1 = Math.min(totalSecs - 1, Math.floor(seg.end));
    for (let t = s0; t <= s1; t++) {
      lexical[t] = Math.max(lexical[t], segLex);
    }

    if (seg.words.length > 0) {
      for (const w of seg.words) {
        const wt = Math.min(totalSecs - 1, Math.max(0, Math.floor(Number(w.start) || seg.start)));
        wps[wt] += 1;
      }
    } else {
      const wc = seg.text.trim().split(/\s+/).filter(Boolean).length;
      const dur = Math.max(1, seg.end - seg.start);
      const rate = wc / dur;
      for (let t = s0; t <= s1; t++) wps[t] = Math.max(wps[t], rate);
    }
  }

  return { wps, pauseBefore, lexical, sortedSegs };
}

const CASUAL_FILLER_START_RE = /^(?:so\b|um+\b|uh+\b|okay\b|ok\b|alright\b|yeah\b|anyway\b|well\b|just\b)/i;

function segmentExcitementCount(text) {
  const txt = String(text || '');
  const lexMatches = (txt.match(EXCITEMENT_RE) || []).length;
  const punctMatches = (txt.match(/[!?]+/g) || []).length;
  return lexMatches + punctMatches;
}

export function snapPeakWindowBounds({ peakSec, durationSec, sortedSegs, wps, audioZ, lexical = [], curve = [], boundsScale = null }) {
  const dur = Math.max(2, Number(durationSec) || 30);
  const shortClip = dur < 40;
  const minLen = shortClip ? Math.max(3, Math.floor(dur / 4)) : 12;
  const maxLen = Math.min(58, dur);

  // Optional tuning-only override (benchmark/print paths): scales the lead/tail targets AFTER
  // the short-clip scaling above. Null/1 multipliers keep production behavior byte-identical.
  const scaleMultiplier = value => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : 1;
  };
  const leadScale = boundsScale == null ? 1 : scaleMultiplier(boundsScale.lead);
  const tailScale = boundsScale == null ? 1 : scaleMultiplier(boundsScale.tail);

  // Balanced setup->climax->payoff targets so lead doesn't drag back into dead pre-setup filler.
  const idealLead = (shortClip ? Math.min(5, dur * 0.4) : 8) * leadScale;
  const idealTail = (shortClip ? Math.min(5, dur * 0.35) : 9) * tailScale;

  let start = Math.max(0, peakSec - idealLead);
  let end = Math.min(dur, peakSec + idealTail);

  if (end - start < minLen) {
    start = Math.max(0, Math.min(start, end - minLen));
    end = Math.min(dur, Math.max(end, start + minLen));
  }

  const sliceMean = (arr, s0, s1) => {
    if (!Array.isArray(arr) || arr.length === 0) return 0;
    const lo = Math.max(0, Math.floor(s0));
    const hi = Math.min(arr.length - 1, Math.floor(s1));
    if (hi < lo) return 0;
    let sum = 0;
    for (let k = lo; k <= hi; k++) sum += Number(arr[k] || 0);
    return sum / (hi - lo + 1);
  };

  if (sortedSegs.length > 0) {
    let bestStart = start;
    let bestStartScore = Infinity;
    const baselineCurve = sliceMean(curve, 0, Math.max(1, durationSec));
    for (let i = 0; i < sortedSegs.length; i++) {
      const seg = sortedSegs[i];
      if (seg.start < Math.max(0, peakSec - 20) || seg.start > peakSec - Math.min(4, minLen * 0.35)) continue;
      const txt = seg.text.trim();
      const prev = i > 0 ? sortedSegs[i - 1] : null;
      const distPenalty = Math.abs((peakSec - idealLead) - seg.start);
      const prevEndsSentence = !prev || /[.!?]$/.test(prev.text.trim()) || (seg.start - prev.end >= 0.45);
      const segSignal = segmentExcitementCount(txt);
      const segLex = Math.max(segSignal > 0 ? 1 : 0, sliceMean(lexical, seg.start, seg.end));
      const isFillerStart = segSignal === 0 && CASUAL_FILLER_START_RE.test(txt);
      const repeatedFlatPrev = prev && prev.text.trim() === txt && segSignal === 0;
      const prevFillerTransition = prev && segmentExcitementCount(prev.text) === 0 &&
        (prev.text.trim() === (i > 1 ? sortedSegs[i - 2].text.trim() : '') || CASUAL_FILLER_START_RE.test(prev.text.trim())) &&
        (segSignal > 0 || sliceMean(curve, seg.start, seg.end) > baselineCurve * 1.15);

      const signalAdj =
        (prevEndsSentence ? -4.5 : 0) +
        (segLex > 0 ? -4.5 : 0) +
        (/[!?]/.test(txt) ? -2.0 : 0) +
        (prevFillerTransition ? -3.5 : 0) +
        (isFillerStart ? 6.5 : 0) +
        (repeatedFlatPrev ? 4.0 : 0);

      const score = distPenalty + signalAdj;
      if (score < bestStartScore) {
        bestStartScore = score;
        bestStart = Math.max(0, seg.start - 0.15);
      }
    }
    start = bestStart;

    let bestEnd = end;
    let bestEndScore = Infinity;
    for (let i = 0; i < sortedSegs.length; i++) {
      const seg = sortedSegs[i];
      if (seg.end < peakSec + Math.min(2, minLen * 0.25) || seg.end > Math.min(dur, start + maxLen)) continue;
      const txt = seg.text.trim();
      const distPenalty = Math.abs((peakSec + idealTail) - seg.end);
      const endsSentence = /[.!?]$/.test(txt);
      const segSignal = segmentExcitementCount(txt);
      const isFlatFiller = segSignal === 0 && CASUAL_FILLER_START_RE.test(txt);
      const score = distPenalty - (endsSentence ? 4.5 : 0) - (segSignal > 0 ? 2.5 : 0) + (isFlatFiller ? 6.0 : 0);
      if (score < bestEndScore) {
        bestEndScore = score;
        bestEnd = Math.min(dur, seg.end + 0.25);
      }
    }
    end = bestEnd;
  }

  if (end - start < minLen) {
    end = Math.min(dur, start + minLen);
    if (end - start < minLen) start = Math.max(0, end - minLen);
  }
  if (end - start > maxLen) {
    const desiredStart = Math.max(0, peakSec - maxLen * 0.6);
    start = Math.min(start, desiredStart);
    end = Math.min(dur, start + maxLen);
  }

  const wordSnapped = snapBoundsToWords({ start, end, dur, minLen, maxLen, segments: sortedSegs });
  if (wordSnapped) {
    start = wordSnapped.start;
    end = wordSnapped.end;
  }

  while (start + minLen + 1 < end && Math.floor(start) < wps.length) {
    const idx = Math.floor(start);
    if (wps[idx] === 0 && (audioZ[idx] ?? 0) < -0.5 && start + 1 < peakSec - 3) {
      start += 1;
    } else {
      break;
    }
  }

  return {
    start_sec: Number(start.toFixed(2)),
    end_sec: Number(Math.min(dur, Math.max(start + Math.min(2, dur), end)).toFixed(2)),
  };
}
