import { COUNT_LIMITS } from '../db/constants.js';
import { HOOK_MAX_CHARS, HOOK_MAX_WORDS, countHookWords } from '../hermes/memory.js';
import { BadRequestError } from './errors.js';

export function parseHookInput(rawHook) {
  if (typeof rawHook !== 'string') throw new BadRequestError('hook must be a string');
  const cleaned = rawHook.replace(/\s+/g, ' ').trim();
  const words = countHookWords(cleaned);
  if (words === 0) throw new BadRequestError('hook must not be empty');
  if (words > HOOK_MAX_WORDS) throw new BadRequestError(`hook must be at most ${HOOK_MAX_WORDS} words`);
  if (cleaned.length > HOOK_MAX_CHARS) throw new BadRequestError(`hook must be at most ${HOOK_MAX_CHARS} characters`);
  return cleaned;
}

export function parseBoundedInteger(rawValue, { field, min, max, fallback }) {
  if (rawValue === undefined || rawValue === null || rawValue === '') return fallback;
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) {
    throw new BadRequestError(`${field} must be an integer between ${min} and ${max}.`);
  }
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

export function parseTranscriptSegmentEdit(body, existingSegment) {
  const segStart = Number(existingSegment?.start_sec ?? existingSegment?.start ?? 0);
  const segEnd = Math.max(segStart + 0.1, Number(existingSegment?.end_sec ?? existingSegment?.end ?? segStart + 0.1));
  const segDur = segEnd - segStart;

  let rawWords = null;
  if (body?.words !== undefined) {
    if (!Array.isArray(body.words) || body.words.length === 0 || body.words.length > 200) {
      throw new BadRequestError('words must be a non-empty array of at most 200 items');
    }
    rawWords = body.words;
  } else if (typeof body?.text === 'string') {
    const tokens = body.text.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) throw new BadRequestError('transcript text must not be empty');
    rawWords = tokens.map(word => ({ word }));
  } else {
    throw new BadRequestError('provide transcript text or words to update');
  }
  if (typeof body?.text === 'string' && body.text.trim().length > 2000) {
    throw new BadRequestError('transcript text must be at most 2000 characters');
  }

  const existingWords = Array.isArray(existingSegment?.words) ? existingSegment.words : [];
  const clampTime = value => Math.max(segStart, Math.min(segEnd, Number(value)));
  const words = rawWords.map((raw, idx) => {
    const wordText = typeof raw === 'string' ? raw.trim() : String(raw?.word || '').trim();
    if (!wordText || wordText.length > 80) {
      throw new BadRequestError(`word ${idx + 1} must be 1-80 characters`);
    }
    const inherited = existingWords[idx];
    let start = Number.isFinite(Number(raw?.start)) && raw?.start !== undefined
      ? clampTime(raw.start)
      : (inherited && Number.isFinite(Number(inherited.start)) ? clampTime(inherited.start) : segStart + (segDur * idx) / rawWords.length);
    let end = Number.isFinite(Number(raw?.end)) && raw?.end !== undefined
      ? clampTime(raw.end)
      : (inherited && Number.isFinite(Number(inherited.end)) ? clampTime(inherited.end) : segStart + (segDur * (idx + 1)) / rawWords.length);
    if (end <= start) end = Math.min(segEnd, start + 0.05);
    if (end <= start) start = Math.max(segStart, end - 0.05);
    const rawProbability = raw?.probability !== undefined ? Number(raw.probability) : Number(inherited?.probability);
    const word = { start: Number(start.toFixed(3)), end: Number(end.toFixed(3)), word: wordText };
    if (Number.isFinite(rawProbability)) word.probability = Math.max(0, Math.min(1, Math.round(rawProbability * 1000) / 1000));
    return word;
  });

  return { text: words.map(w => w.word).join(' '), words };
}

export function parseManualClipWindow(body, dur) {
  let startSec;
  let endSec;
  if (body.peak_sec != null && body.start_sec == null) {
    const peak = Number(body.peak_sec);
    if (!Number.isFinite(peak) || peak < 0 || peak > dur) {
      throw new BadRequestError('peak_sec must fall within source duration.');
    }
    startSec = Math.max(0, peak - 12);
    endSec = Math.min(dur, Math.max(startSec + Math.min(dur, 18), peak + 8));
  } else {
    startSec = Number(body.start_sec);
    endSec = Number(body.end_sec);
  }
  const minClip = Math.min(dur, 2);
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 ||
      endSec > dur + 0.25 || (endSec - startSec) < minClip || (endSec - startSec) > 60) {
    throw new BadRequestError(`Clip window [${startSec}, ${endSec}] must be 2s..60s within [0, ${dur.toFixed(1)}s].`);
  }
  return {
    start: Number(startSec.toFixed(2)),
    end: Number(Math.min(dur, endSec).toFixed(2)),
  };
}

export function parseMoreClipsOptions(body) {
  const count = parseBoundedInteger(body.count, {
    field: 'count', min: COUNT_LIMITS.MORE_CLIPS_MIN, max: COUNT_LIMITS.MORE_CLIPS_MAX, fallback: COUNT_LIMITS.MORE_CLIPS_DEFAULT,
  });
  const renderTopN = parseBoundedInteger(body.render_top_n, {
    field: 'render_top_n', min: COUNT_LIMITS.RENDER_TOP_N_MIN, max: COUNT_LIMITS.MORE_CLIPS_RENDER_TOP_N_MAX, fallback: 0,
  });
  const minScore = body.min_score === undefined || body.min_score === null || body.min_score === ''
    ? null
    : parseBoundedInteger(body.min_score, {
        field: 'min_score', min: COUNT_LIMITS.MIN_SCORE_MIN, max: COUNT_LIMITS.MIN_SCORE_MAX, fallback: 0,
      });
  const mode = body.mode === 'all_best' ? 'all_best' : 'fixed';
  return { count, renderTopN, minScore, mode };
}
