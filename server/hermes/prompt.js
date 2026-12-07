import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { resolveModelProvider } from './capabilities.js';
import { ALLOWED_TAGS } from './memory.js';
import { buildExcerptForWindow } from './transcript.js';

function tryParseClipContainer(raw) {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return null;
  for (const variant of [cleaned, cleaned.replace(/,\s*([}\]])/g, '$1')]) {
    try {
      const parsed = JSON.parse(variant);
      if (Array.isArray(parsed)) return parsed;
      if (Array.isArray(parsed?.clips)) return parsed.clips;
      if (Array.isArray(parsed?.items)) return parsed.items;
      if (Array.isArray(parsed?.results)) return parsed.results;
    } catch {}
  }
  return null;
}

function scanBalancedJsonArrays(text) {
  const arrays = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '[') continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '[') depth++;
      else if (ch === ']') {
        depth--;
        if (depth === 0) {
          const parsed = tryParseClipContainer(text.slice(i, j + 1));
          if (Array.isArray(parsed)) arrays.push(parsed);
          break;
        }
      }
    }
  }
  return arrays;
}

export function extractJsonArray(text) {
  const cleaned = String(text || '').trim();
  const candidates = [];

  const direct = tryParseClipContainer(cleaned);
  if (direct) candidates.push(direct);

  for (const m of cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const inner = tryParseClipContainer(m[1]);
    if (inner) candidates.push(inner);
  }
  for (const arr of scanBalancedJsonArrays(cleaned)) {
    candidates.push(arr);
  }

  const clipLike = candidates.find(arr => arr.some(x => x && typeof x === 'object' && ('start_sec' in x || 'start' in x || 'hook' in x)));
  if (clipLike) return clipLike;
  const emptyExplicit = candidates.find(arr => arr.length === 0);
  if (emptyExplicit) return emptyExplicit;
  const anyNonStringObj = candidates.find(arr => arr.some(x => x && typeof x === 'object'));
  if (anyNonStringObj) return anyNonStringObj;

  throw new Error('Hermes response did not contain a valid JSON array of clips');
}

export function isHermesModelAccessError(message) {
  return /billing|credits exhausted|requires available credits|usable \$0\.00|no active subscription|http\s*4(?:0[1234]|29)|(?:not|isn't|is not)\s+available\s+on|model .* not found|does not exist|unknown model|insufficient.*(?:credits|quota|balance)|ratelimiterror|too many requests|timed out after|max_iterations_reached/i.test(String(message || ''));
}

const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

function cleanHermesError(res) {
  const raw = `${res.stderr || ''}\n${res.stdout || ''}`
    .replace(ANSI_RE, '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !/^session_id:\s*/i.test(l))
    .join(' ');
  return raw.slice(0, 360) || `hermes exited with code ${res.code}`;
}

export function buildHermesCliArgs(reasoningOverride = null, imagePath = null, modelOverride = null, providerOverride = null) {
  const cfg = getConfig().hermes;
  const reasoning = String(reasoningOverride || cfg.reasoning || 'medium').trim() || 'medium';
  const model = String(modelOverride || cfg.model || '').trim() || null;
  const provider = String(providerOverride || cfg.provider || resolveModelProvider(model) || '').trim() || null;
  const args = [
    'chat',
    '--query-file', '-',
    '--oneshot',
    '-Q',
    '--safe-mode',
    '--source', 'tool',
    '--max-turns', '1',
    '--reasoning', reasoning,
  ];
  if (imagePath) args.push('--image', imagePath);
  if (model) args.push('-m', model);
  if (provider) args.push('--provider', provider);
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
  model = null,
  imagePath = null,
  onChild = null,
}) {
  const excludedInWindow = (excludedIntervals || [])
    .filter(ex => Number(ex.end_sec) >= windowStartSec && Number(ex.start_sec) <= windowEndSec)
    .slice(0, 40)
    .map(ex => [Number(ex.start_sec), Number(ex.end_sec)]);

  const isAllBest = discoveryMode === 'all_best';
  const nonNeutralMemory = (memorySummary || []).filter(m => Math.abs(Number(m.weight) - 1.0) >= 0.02 || Number(m.samples) > 0);
  const compactHotspots = chapterHotspots.map(h => ({
    t: h.peak_sec,
    s: h.suggested_start,
    e: h.suggested_end,
    sc: h.peak_score,
    sig: h.signals,
    txt: h.transcript,
  }));
  const promptLines = [
    'You are the ClipSmith clip-selection director. Do NOT call any tools or run any commands; reply in one turn with ONLY a raw JSON array of genuinely compelling vertical Shorts.',
    `Total dur=${dur.toFixed(1)}s | Window=[${windowStartSec.toFixed(1)}, ${windowEndSec.toFixed(1)}] | Preset=${preset} | Mode=${discoveryMode}`,
    imagePath ? 'An attached keyframe grid captures frames at hotspots — reward visual expressions or scene changes.' : null,
    isAllBest
      ? `Quota: Up to ${targetCount} standalone peaks. Return [] if chapter is calm/filler — NEVER pad weak clips.`
      : `Target clip count: up to ${targetCount}`,
    `Framing: Start with 6-15s setup before climax, end cleanly on complete sentence/payoff. Bounds: ${minLen}s..${maxLen}s within [${windowStartSec.toFixed(1)}, ${windowEndSec.toFixed(1)}].`,
    excludedInWindow.length > 0 ? `Avoid intervals: ${JSON.stringify(excludedInWindow)}` : null,
    'Rubric base_score: 20-49 weak, 50-64 decent, 65-79 strong standalone, 80-95 undeniable climax.',
    `Tags (1-3): ${ALLOWED_TAGS.join(', ')}`,
    nonNeutralMemory.length > 0 ? `Memory: ${JSON.stringify(nonNeutralMemory)}` : null,
    feedbackNotes.length > 0 ? `Feedback: ${JSON.stringify(feedbackNotes)}` : null,
    compactHotspots.length > 0
      ? `Hotspots (t=peak,s=start,e=end,sc=score,sig=signals): ${JSON.stringify(compactHotspots)}`
      : `Peaks(s): ${JSON.stringify(audioPeaks.slice(0, 25))}`,
    `Transcript: ${JSON.stringify(transcriptPreview)}`,
    'Schema: {"start_sec":number,"end_sec":number,"hook":string(<=8w),"caption":string,"tags":string[],"rationale":string(<=14w citing peak signals),"thumbnail_concept":string,"base_score":integer 20..95}',
  ].filter(Boolean);

  const hermesTimeoutMs = getConfig().hermes.timeoutMs;
  const effectiveTimeoutMs = hermesTimeoutMs > 0 ? hermesTimeoutMs : 180_000;
  const promptText = promptLines.join('\n');
  let res = await runProcess(hermes, buildHermesCliArgs(reasoning, imagePath, model), {
    stdinText: promptText,
    timeoutMs: effectiveTimeoutMs,
    onChild,
  });
  if (imagePath && (res.code !== 0 || !res.stdout.trim())) {
    res = await runProcess(hermes, buildHermesCliArgs(reasoning, null, model), {
      stdinText: promptText,
      timeoutMs: effectiveTimeoutMs,
      onChild,
    });
  }
  const rawOutput = (res.stdout || res.stderr || '').trim();
  try {
    if (res.code !== 0 && (!res.stdout.trim() || isHermesModelAccessError(rawOutput))) {
      throw new Error(cleanHermesError(res));
    }
    return { parsed: extractJsonArray(res.stdout), rawResponse: res.stdout };
  } catch (err) {
    const cliErrMsg = res.code !== 0 ? cleanHermesError(res) : err.message;
    const wrapped = new Error(cliErrMsg);
    wrapped.rawOutput = rawOutput;
    wrapped.isModelAccessError = isHermesModelAccessError(cliErrMsg);
    throw wrapped;
  }
}

export async function critiqueCandidatesWithHermes({ hermes, candidates, durationSec, preset, discoveryMode, reasoning, model = null, onChild = null }) {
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
    'You are the final ruthless Shorts editor reviewing candidate cuts. Do NOT call any tools; reply with ONLY a raw JSON array.',
    `Video duration: ${durationSec.toFixed(1)}s | Preset: ${preset} | Discovery mode: ${discoveryMode}`,
    'For each strong standalone clip you keep, return {"start_sec": number, "end_sec": number, "hook": string (punchy <= 7 words), "caption": string, "tags": string[], "rationale": string, "base_score": integer 20..95}.',
    discoveryMode === 'all_best'
      ? 'Drop any candidate that lacks a real setup+payoff, feels like mid-conversation filler, or starts mid-sentence.'
      : 'Tighten weak hooks and fix incomplete start/end boundaries where possible.',
    `Candidates: ${JSON.stringify(compact)}`,
  ].join('\n');

  const res = await runProcess(hermes, buildHermesCliArgs(reasoning, null, model), {
    stdinText: prompt,
    timeoutMs: getConfig().hermes.timeoutMs > 0 ? getConfig().hermes.timeoutMs : 180_000,
    onChild,
  });
  if (res.code !== 0 && (!res.stdout.trim() || isHermesModelAccessError(`${res.stdout}\n${res.stderr}`))) return null;
  const parsed = extractJsonArray(res.stdout);
  return { parsed, rawResponse: res.stdout };
}
