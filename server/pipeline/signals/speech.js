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

export function snapPeakWindowBounds({ peakSec, durationSec, sortedSegs, wps, audioZ }) {
  const dur = Math.max(2, Number(durationSec) || 30);
  const shortClip = dur < 40;
  const minLen = shortClip ? Math.max(3, Math.floor(dur / 4)) : 12;
  const maxLen = Math.min(58, dur);

  const idealLead = shortClip ? Math.min(6, dur * 0.45) : 12;
  const idealTail = shortClip ? Math.min(5, dur * 0.35) : 8;

  let start = Math.max(0, peakSec - idealLead);
  let end = Math.min(dur, peakSec + idealTail);

  if (end - start < minLen) {
    start = Math.max(0, Math.min(start, end - minLen));
    end = Math.min(dur, Math.max(end, start + minLen));
  }

  if (sortedSegs.length > 0) {
    let bestStart = start;
    let bestStartScore = Infinity;
    for (let i = 0; i < sortedSegs.length; i++) {
      const seg = sortedSegs[i];
      if (seg.start < Math.max(0, peakSec - 24) || seg.start > peakSec - Math.min(4, minLen * 0.4)) continue;
      const distPenalty = Math.abs((peakSec - idealLead) - seg.start);
      const prevEndsSentence = i === 0 || /[.!?]$/.test(sortedSegs[i - 1].text.trim()) || (seg.start - sortedSegs[i - 1].end >= 0.45);
      const score = distPenalty - (prevEndsSentence ? 4.5 : 0);
      if (score < bestStartScore) {
        bestStartScore = score;
        bestStart = Math.max(0, seg.start - 0.15);
      }
    }
    start = bestStart;

    let bestEnd = end;
    let bestEndScore = Infinity;
    for (const seg of sortedSegs) {
      if (seg.end < peakSec + Math.min(2, minLen * 0.25) || seg.end > Math.min(dur, start + maxLen)) continue;
      const distPenalty = Math.abs((peakSec + idealTail) - seg.end);
      const endsSentence = /[.!?]$/.test(seg.text.trim());
      const score = distPenalty - (endsSentence ? 4.5 : 0);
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
