import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { ALLOWED_TAGS } from './memory.js';
import { buildExcerptForWindow } from './transcript.js';

export function extractJsonArray(text) {
  const cleaned = String(text || '').trim();
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : cleaned;

  try {
    const parsed = JSON.parse(candidate);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.clips)) return parsed.clips;
  } catch {}

  const start = candidate.indexOf('[');
  const end = candidate.lastIndexOf(']');
  if (start !== -1 && end > start) {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    if (Array.isArray(parsed)) return parsed;
  }
  throw new Error('Hermes response did not contain a valid JSON array of clips');
}

export function buildHermesCliArgs(reasoningOverride = null, imagePath = null) {
  const cfg = getConfig().hermes;
  const reasoning = String(reasoningOverride || cfg.reasoning || 'medium').trim() || 'medium';
  const args = [
    'chat',
    '--query-file', '-',
    '--oneshot',
    '-Q',
    '--ignore-rules',
    '--source', 'tool',
    '--max-turns', '1',
    '--reasoning', reasoning,
  ];
  if (imagePath) args.push('--image', imagePath);
  if (cfg.runBudget > 0) args.push('--run-budget', String(cfg.runBudget));
  if (cfg.model) args.push('-m', cfg.model);
  if (cfg.provider) args.push('--provider', cfg.provider);
  return args;
}

export function formatChapterHotspots(multimodalProfile, segments, windowStartSec, windowEndSec) {
  if (!multimodalProfile?.hotspots?.length) return [];
  return multimodalProfile.hotspots
    .filter(h => h.peak_sec >= windowStartSec && h.peak_sec <= windowEndSec)
    .slice(0, 12)
    .map(h => ({
      peak_sec: h.peak_sec,
      suggested_start: h.start_sec,
      suggested_end: h.end_sec,
      peak_score: h.peak_score,
      signals: h.reasons,
      transcript: buildExcerptForWindow(segments, h.start_sec, h.end_sec, 220),
    }));
}

export async function invokeHermesWindow({
  hermes,
  dur,
  windowStartSec,
  windowEndSec,
  preset,
  discoveryMode,
  targetCount,
  minLen,
  maxLen,
  memorySummary,
  feedbackNotes,
  audioPeaks,
  transcriptPreview,
  chapterHotspots,
  excludedIntervals = [],
  reasoning = null,
  imagePath = null,
  onChild = null,
}) {
  const excludedInWindow = (excludedIntervals || [])
    .filter(ex => Number(ex.end_sec) >= windowStartSec && Number(ex.start_sec) <= windowEndSec)
    .slice(0, 40)
    .map(ex => [Number(ex.start_sec), Number(ex.end_sec)]);

  const isAllBest = discoveryMode === 'all_best';
  const promptLines = [
    'You are the ClipSmith clip-selection director. Return ONLY a raw JSON array (no markdown prose outside JSON) of genuinely compelling vertical Shorts.',
    `Total video duration_sec: ${dur.toFixed(2)}`,
    `Active chapter window: [${windowStartSec.toFixed(2)}, ${windowEndSec.toFixed(2)}]`,
    `Preset: ${preset} | Discovery mode: ${discoveryMode}`,
    imagePath ? 'An attached keyframe grid captures frames at the detected hotspots — reward visual reactions, facecam expressions, or exciting on-screen changes.' : null,
    isAllBest
      ? `Quota rule: Select ONLY genuine standalone peak moments (up to ${targetCount}). If this chapter is calm chatter or filler with zero real peaks, return [] — NEVER pad weak filler.`
      : `Target clip count for this pass: up to ${targetCount}`,
    `Framing rules: Start each clip with 6-15s of narrative/conversational SETUP before the climax, keep the peak reaction/line inside the middle-to-end of the clip, and finish cleanly on a complete sentence or payoff. Bounds: ${minLen}s..${maxLen}s within [${windowStartSec.toFixed(2)}, ${windowEndSec.toFixed(2)}].`,
    excludedInWindow.length > 0
      ? `Already picked intervals to AVOID overlapping: ${JSON.stringify(excludedInWindow)}`
      : null,
    `Calibrated base_score rubric: 20-49 = weak/ramblings/incomplete context; 50-64 = decent point; 65-79 = strong standalone clip with clear setup+payoff; 80-95 = undeniable viral climax (confirmed by multimodal signals + standalone clarity). Reserve 75+ strictly for top peaks.`,
    `Allowed tags (use 1-3 per clip): ${ALLOWED_TAGS.join(', ')}`,
    `Learned Hermes memory weights: ${JSON.stringify(memorySummary)}`,
    `Recent user feedback: ${JSON.stringify(feedbackNotes)}`,
    chapterHotspots.length > 0
      ? `Algorithmic multimodal hotspots detected in this window (audio z-score, FFmpeg scdet visual motion/cuts, pause->punchline, speech rate, Most Replayed heatmap): ${JSON.stringify(chapterHotspots)}`
      : `Audio energy peaks (seconds): ${JSON.stringify(audioPeaks.slice(0, 25))}`,
    `Annotated transcript windows: ${JSON.stringify(transcriptPreview)}`,
    'Output JSON schema per item: {"start_sec": number, "end_sec": number, "hook": string (<= 8 words), "caption": string, "tags": string[], "rationale": string (cite specific peak signals + why it lands standalone), "thumbnail_concept": string, "base_score": integer 20..95}.',
  ].filter(Boolean);

  const hermesTimeoutMs = getConfig().hermes.timeoutMs;
  const promptText = promptLines.join('\n');
  let res = await runProcess(hermes, buildHermesCliArgs(reasoning, imagePath), {
    stdinText: promptText,
    timeoutMs: hermesTimeoutMs > 0 ? hermesTimeoutMs : 0,
    onChild,
  });
  if (imagePath && (res.code !== 0 || !res.stdout.trim())) {
    res = await runProcess(hermes, buildHermesCliArgs(reasoning, null), {
      stdinText: promptText,
      timeoutMs: hermesTimeoutMs > 0 ? hermesTimeoutMs : 0,
      onChild,
    });
  }
  if (res.code !== 0 && !res.stdout.trim()) {
    throw new Error((res.stderr || `hermes exited with code ${res.code}`).trim().slice(0, 400));
  }
  return { parsed: extractJsonArray(res.stdout), rawResponse: res.stdout };
}

export async function critiqueCandidatesWithHermes({ hermes, candidates, durationSec, preset, discoveryMode, reasoning, onChild = null }) {
  if (!candidates || candidates.length === 0) return candidates;
  const compact = candidates.slice(0, 24).map((c, idx) => ({
    idx,
    start_sec: c.start_sec,
    end_sec: c.end_sec,
    hook: c.hook,
    base_score: c.base_score,
    tags: c.tags,
    excerpt: (c.excerpt || '').slice(0, 240),
    rationale: (c.rationale || '').slice(0, 180),
  }));
  const prompt = [
    'You are the final ruthless Shorts editor reviewing candidate cuts. Return ONLY a raw JSON array.',
    `Video duration: ${durationSec.toFixed(1)}s | Preset: ${preset} | Discovery mode: ${discoveryMode}`,
    'For each strong standalone clip you keep, return {"start_sec": number, "end_sec": number, "hook": string (punchy <= 7 words), "caption": string, "tags": string[], "rationale": string, "base_score": integer 20..95}.',
    discoveryMode === 'all_best'
      ? 'Drop any candidate that lacks a real setup+payoff, feels like mid-conversation filler, or starts mid-sentence.'
      : 'Tighten weak hooks and fix incomplete start/end boundaries where possible.',
    `Candidates: ${JSON.stringify(compact)}`,
  ].join('\n');

  const res = await runProcess(hermes, buildHermesCliArgs(reasoning), {
    stdinText: prompt,
    timeoutMs: getConfig().hermes.timeoutMs,
    onChild,
  });
  if (res.code !== 0 && !res.stdout.trim()) return null;
  const parsed = extractJsonArray(res.stdout);
  return { parsed, rawResponse: res.stdout };
}
