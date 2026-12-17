import { addClipOverlay, listBrollAssets } from './broll.js';
import { embedTextClip, scoreAssetSemanticAndTags } from './broll-embeddings.js';

const FILLER_RE = /\b(um+|uh+|basically|actually|you know|literally|kind of|sort of)\b/i;

/**
 * Automatically finds topic transitions, filler pauses, and low-visual-activity spans inside a clip
 * and schedules matching local B-roll assets as non-overlapping cutaway/PiP overlays.
 */
export async function suggestAutoBrollOverlays(db, {
  clip,
  transcript = [],
  visualTimeline = [],
  mode = 'cutaway',
  maxOverlays = 3,
} = {}) {
  const assets = listBrollAssets(db);
  if (assets.length === 0 || !clip) return [];
  const cStart = Number(clip.start_sec) || 0;
  const cEnd = Number(clip.end_sec) || cStart + Number(clip.duration_sec || 10);
  const cDur = Math.max(2, cEnd - cStart);

  const candidates = [];
  const inClip = (transcript || []).filter(s => Number(s.end_sec ?? s.end) > cStart && Number(s.start_sec ?? s.start) < cEnd);
  for (let i = 0; i < inClip.length; i++) {
    const seg = inClip[i];
    const relStart = Math.max(0.4, Number(seg.start_sec ?? seg.start) - cStart);
    const txt = String(seg.text || '');
    const spkChanged = i > 0 && inClip[i - 1]?.speaker && seg.speaker && inClip[i - 1].speaker !== seg.speaker;
    const fillerHit = FILLER_RE.test(txt);
    if (spkChanged || fillerHit) {
      candidates.push({ start: relStart, end: Math.min(cDur - 0.3, relStart + 2.5), contextText: txt, priority: spkChanged ? 2 : 1 });
    }
  }

  for (const pt of visualTimeline || []) {
    const t = Number(pt.t);
    if (t >= cStart + 0.5 && t <= cEnd - 2.5 && Number(pt.mafd ?? 1) < 2.5 && Number(pt.sceneScore ?? 0) < 0.1) {
      const rel = t - cStart;
      candidates.push({ start: rel, end: Math.min(cDur - 0.3, rel + 2.5), contextText: `${clip.hook || ''} ${clip.excerpt || ''}`, priority: 1 });
    }
  }

  if (candidates.length === 0 && cDur >= 4) {
    const mid = Number((cDur * 0.45).toFixed(2));
    candidates.push({ start: mid, end: Math.min(cDur - 0.4, mid + 2.5), contextText: `${clip.hook || ''} ${clip.caption || ''}`, priority: 1 });
  }

  candidates.sort((a, b) => (b.priority - a.priority) || (a.start - b.start));
  const picked = [];
  for (const cand of candidates) {
    if (picked.length >= maxOverlays) break;
    if (cand.end - cand.start < 0.8) continue;
    if (picked.some(p => !(cand.end <= p.start_sec + 0.5 || cand.start >= p.end_sec + 0.5))) continue;
    const qVec = await embedTextClip(cand.contextText);
    const rankedAssets = [...assets].sort((a, b) =>
      scoreAssetSemanticAndTags(b, qVec, cand.contextText).combinedScore - scoreAssetSemanticAndTags(a, qVec, cand.contextText).combinedScore
    );
    const best = rankedAssets[0];
    if (!best) continue;
    picked.push(addClipOverlay(db, {
      clipId: clip.id,
      assetId: best.id,
      startSec: Number(cand.start.toFixed(2)),
      endSec: Number(cand.end.toFixed(2)),
      mode,
      opacity: mode === 'pip' ? 0.92 : 1.0,
    }));
  }
  return picked;
}
