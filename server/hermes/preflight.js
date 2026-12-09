import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { resolveModelReasoningCaps } from './capabilities.js';
import { buildHermesCliArgs, cleanHermesError, extractJsonArray, isHermesModelAccessError } from './prompt.js';

export function classifyHermesFailure(errOrMessage) {
  const msg = String(errOrMessage?.message || errOrMessage || '').trim();
  if (/timed out|idle timeout|etimedout/i.test(msg)) {
    return { kind: 'timeout', label: 'timeout', shouldSwitchToDefault: true, message: msg };
  }
  if (/invalid json|did not contain a valid json/i.test(msg)) {
    return { kind: 'invalid_json', label: 'invalid JSON', shouldSwitchToDefault: true, message: msg };
  }
  if (/zero valid.*clips|returned zero/i.test(msg)) {
    return { kind: 'zero_clips', label: 'zero valid clips', shouldSwitchToDefault: false, message: msg };
  }
  if (isHermesModelAccessError(msg)) {
    return { kind: 'model_unavailable', label: 'model unavailable/access', shouldSwitchToDefault: true, message: msg };
  }
  return { kind: 'cli_error', label: 'CLI error', shouldSwitchToDefault: true, message: msg };
}

function pickLightestReasoning(model, fallback = 'medium') {
  const caps = resolveModelReasoningCaps(model);
  const efforts = Array.isArray(caps?.supportedEfforts) ? caps.supportedEfforts : [];
  for (const cand of ['none', 'minimal', 'low', 'medium']) {
    if (efforts.includes(cand)) return cand;
  }
  return efforts[0] || fallback;
}

const FAILED_MODEL_TTL_MS = 5 * 60_000;
const FAILED_MODEL_CACHE = new Map();

export function clearPreflightCache() {
  FAILED_MODEL_CACHE.clear();
}

function resolveEffectivePreflightReasoning(model, requestedReasoning = 'medium') {
  const caps = resolveModelReasoningCaps(model);
  const efforts = Array.isArray(caps?.supportedEfforts) ? caps.supportedEfforts : [];
  if (efforts.length === 0) return requestedReasoning || 'medium';
  if (efforts.includes(requestedReasoning) && ['none', 'minimal', 'low', 'medium'].includes(requestedReasoning)) {
    return requestedReasoning;
  }
  return pickLightestReasoning(model, requestedReasoning);
}

function validatePreflightClipArray(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Hermes response did not contain a valid JSON array of clips');
  }
  const first = items[0];
  if (
    !first ||
    !Number.isFinite(Number(first.start_sec)) ||
    !Number.isFinite(Number(first.end_sec)) ||
    typeof first.hook !== 'string' ||
    !first.hook.trim()
  ) {
    throw new Error('Hermes response did not contain a valid JSON array of clips');
  }
}

async function runCliPreflightCheck({ hermes, model = null, reasoning = 'medium', timeoutMs = 45_000, onChild = null }) {
  const effectiveReasoning = resolveEffectivePreflightReasoning(model, reasoning);
  const res = await runProcess(hermes, buildHermesCliArgs(effectiveReasoning, null, model), {
    stdinText: 'Reply with ONLY a non-empty raw JSON array containing 1 sample clip object (never return [] and do NOT call tools) using this schema: [{"start_sec":5,"end_sec":18,"hook":"Sample moment","caption":"Short caption","tags":["hot_take"],"rationale":"Peak climax","base_score":75}]',
    timeoutMs,
    onChild,
  });
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  if (res.code !== 0 && (!res.stdout?.trim() || isHermesModelAccessError(combined))) {
    throw new Error(cleanHermesError(res));
  }
  validatePreflightClipArray(extractJsonArray(res.stdout));
  return { ok: true };
}

export async function preflightHermesModel({
  hermes,
  model = null,
  defaultModel = null,
  reasoning = 'medium',
  timeoutMs = 45_000,
  onChild = null,
  invokePreflight = null,
}) {
  const cfgTimeout = getConfig().hermes.timeoutMs;
  const boundedMs = Math.max(5_000, Math.min(60_000, Number(timeoutMs) || (cfgTimeout > 0 ? Math.min(45_000, cfgTimeout) : 45_000)));
  const runner = invokePreflight || (opts => runCliPreflightCheck({ ...opts, hermes, timeoutMs: boundedMs, onChild }));
  const cacheKey = `${model || '__default__'}::${reasoning || 'medium'}`;
  const cachedFailure = !invokePreflight ? FAILED_MODEL_CACHE.get(cacheKey) : null;
  const canTryDefaultFor = (m, cls) => m != null && cls.shouldSwitchToDefault && (!defaultModel || m !== defaultModel);
  if (cachedFailure && Date.now() - cachedFailure.ts < FAILED_MODEL_TTL_MS && model != null) {
    if (canTryDefaultFor(model, cachedFailure.classification)) {
      try {
        await runner({ model: null, reasoning });
        return {
          ok: true,
          usedModel: null,
          switchedFrom: model,
          classification: cachedFailure.classification,
          note: `Cached preflight failure [${cachedFailure.classification.label}] on "${model}" — switched directly to CLI default Hermes model.`,
        };
      } catch (fallbackErr) {
        const defClass = classifyHermesFailure(fallbackErr);
        return {
          ok: false,
          usedModel: null,
          switchedFrom: model,
          classification: cachedFailure.classification,
          note: `Cached failure [${cachedFailure.classification.label}] on "${model}"; CLI default fallback also failed [${defClass.label}] (${defClass.message.slice(0, 110)}) — falling back to multimodal heuristic scorer.`,
        };
      }
    }
    return {
      ok: false,
      usedModel: null,
      switchedFrom: model,
      classification: cachedFailure.classification,
      note: `Cached preflight failure [${cachedFailure.classification.label}] on "${model}" (${cachedFailure.classification.message.slice(0, 120)}) — falling back to multimodal heuristic scorer.`,
    };
  }

  try {
    await runner({ model, reasoning });
    return { ok: true, usedModel: model, switchedFrom: null, classification: null, note: null };
  } catch (err) {
    const firstClass = classifyHermesFailure(err);
    if (!invokePreflight && model != null) {
      FAILED_MODEL_CACHE.set(cacheKey, { ts: Date.now(), classification: firstClass });
    }
    const shortErr = firstClass.message.slice(0, 140);
    if (canTryDefaultFor(model, firstClass)) {
      try {
        await runner({ model: null, reasoning });
        return {
          ok: true,
          usedModel: null,
          switchedFrom: model,
          classification: firstClass,
          note: `Preflight [${firstClass.label}] on "${model}" (${shortErr}) — switched globally to CLI default Hermes model.`,
        };
      } catch (fallbackErr) {
        const defClass = classifyHermesFailure(fallbackErr);
        return {
          ok: false,
          usedModel: null,
          switchedFrom: model,
          classification: firstClass,
          note: `Model "${model}" preflight failed [${firstClass.label}] (${shortErr}); CLI default fallback also failed [${defClass.label}] (${defClass.message.slice(0, 110)}) — falling back to multimodal heuristic scorer.`,
        };
      }
    }
    return {
      ok: false,
      usedModel: null,
      switchedFrom: model,
      classification: firstClass,
      note: `Hermes preflight${model ? ` for "${model}"` : ''} failed [${firstClass.label}] (${shortErr}) — falling back to multimodal heuristic scorer.`,
    };
  }
}
