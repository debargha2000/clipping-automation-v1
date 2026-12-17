import { scoreClipCalibrated } from './calibration.js';
import { buildHookFromText, inferTagsFromText } from './memory.js';
import { buildExcerptForWindow, fmtTime } from './transcript.js';

/**
 * Slices long streams/podcasts/tutorials into coherent chronological 60s-600s narrative episodes,
 * preferring real YouTube chapters from signals.json and falling back to pause/topic windows.
 */
export function buildEpisodicClips({
  segments = [],
  chapters = [],
  durationSec = 0,
  preset = 'podcast',
  memory = [],
  minEpisodeSec = 60,
  maxEpisodeSec = 600,
  maxEpisodes = 24,
} = {}) {
  const dur = Math.max(2, Number(durationSec) || 0);
  const segs = Array.isArray(segments) ? segments : [];
  const rawWindows = [];

  if (Array.isArray(chapters) && chapters.length >= 2) {
    let curStart = Math.max(0, Number(chapters[0].start_time ?? chapters[0].start_sec ?? 0));
    let curTitle = String(chapters[0].title || 'Episode 1').trim();
    for (let i = 0; i < chapters.length; i++) {
      const ch = chapters[i];
      const chEnd = Math.min(dur || Infinity, Number(ch.end_time ?? ch.end_sec ?? dur));
      const span = chEnd - curStart;
      if (span >= minEpisodeSec && span <= maxEpisodeSec) {
        rawWindows.push({ start: curStart, end: chEnd, title: curTitle });
        curStart = chEnd;
        curTitle = String(chapters[i + 1]?.title || `Episode ${rawWindows.length + 1}`).trim();
      } else if (span > maxEpisodeSec) {
        let p = curStart;
        let part = 1;
        while (p + 30 < chEnd && rawWindows.length < maxEpisodes) {
          const sliceEnd = Math.min(chEnd, p + maxEpisodeSec);
          rawWindows.push({ start: p, end: sliceEnd, title: `${curTitle} (Part ${part++})` });
          p = sliceEnd;
        }
        curStart = chEnd;
        curTitle = String(chapters[i + 1]?.title || `Episode ${rawWindows.length + 1}`).trim();
      }
    }
    if (dur > 0 && dur - curStart >= Math.min(minEpisodeSec, 30) && rawWindows.length < maxEpisodes) {
      rawWindows.push({ start: curStart, end: Math.min(dur, curStart + maxEpisodeSec), title: curTitle });
    }
  }

  if (rawWindows.length === 0 && dur > 0) {
    const segDur = dur <= minEpisodeSec ? dur : Math.min(maxEpisodeSec, Math.max(minEpisodeSec, Math.round(dur / Math.max(2, Math.min(8, Math.round(dur / 240))))));
    for (let s = 0, ep = 1; s + Math.min(15, segDur * 0.4) < dur && ep <= maxEpisodes; s += segDur, ep++) {
      const e = Math.min(dur, s + segDur);
      rawWindows.push({ start: Number(s.toFixed(2)), end: Number(e.toFixed(2)), title: `Episode ${ep}` });
    }
  }

  return rawWindows.slice(0, maxEpisodes).map((w, idx) => {
    const excerpt = buildExcerptForWindow(segs, w.start, w.end, 360);
    const tags = inferTagsFromText(excerpt || w.title, preset);
    const hook = w.title && w.title !== `Episode ${idx + 1}` ? w.title.slice(0, 95) : (buildHookFromText(excerpt, preset) || `Episode ${idx + 1}`);
    const baseScore = Math.max(62, Math.min(95, 76 + (chapters?.length >= 2 ? 6 : 0) + Math.min(10, Math.floor((excerpt?.length || 0) / 40))));
    const scored = scoreClipCalibrated({ baseScore, tags, hook, memory, sampleCount: 1 });
    const score = Math.max(50, Math.min(99, Math.round(scored.score)));
    const epIdx = idx + 1;
    return {
      episode_index: epIdx,
      hook,
      caption: `${hook}\n\n${excerpt.slice(0, 160)}`,
      rationale: `Episode ${epIdx} narrative arc (${fmtTime(w.start)}-${fmtTime(w.end)}).`,
      excerpt,
      tags,
      base_score: baseScore,
      feedback_boost: Number((scored.feedback_boost || 0).toFixed(2)),
      score,
      start_sec: Number(w.start.toFixed(2)),
      end_sec: Number(w.end.toFixed(2)),
      duration_sec: Number((w.end - w.start).toFixed(2)),
      start_label: fmtTime(w.start),
      end_label: fmtTime(w.end),
      thumbnail_concept: `Episode ${epIdx} title frame (${fmtTime(w.start)})`,
    };
  });
}
