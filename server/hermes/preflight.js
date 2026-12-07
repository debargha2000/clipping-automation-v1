import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { resolveModelReasoningCaps } from './capabilities.js';
import { buildHermesCliArgs, extractJsonArray, isHermesModelAccessError } from './prompt.js';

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

export function pickLightestReasoning(model, fallback = 'medium') {
  const caps = resolveModelReasoningCaps(model);
  const efforts = Array.isArray(caps?.supportedEfforts) ? caps.supportedEfforts : [];
  for (const cand of ['none', 'minimal', 'low', 'medium']) {
    if (efforts.includes(cand)) return cand;
  }
  return efforts[0] || fallback;
}

async function runCliPreflightCheck({ hermes, model = null, timeoutMs = 15_000, onChild = null }) {
  const lightReasoning = pickLightestReasoning(model, 'low');
  const res = await runProcess(hermes, buildHermesCliArgs(lightReasoning, null, model), {
    stdinText: 'Reply with ONLY the raw JSON array [{"ok":true}] and nothing else.',
    timeoutMs,
    onChild,
  });
  const raw = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  if (res.code !== 0 && (!res.stdout?.trim() || isHermesModelAccessError(raw))) {
    throw new Error(raw.slice(0, 320) || `hermes exited with code ${res.code}`);
  }
  extractJsonArray(res.stdout);
  return { ok: true };
}

export async function preflightHermesModel({
  hermes,
  model = null,
  reasoning = 'medium',
  timeoutMs = 15_000,
  onChild = null,
  invokePreflight = null,
}) {
  const cfgTimeout = getConfig().hermes.timeoutMs;
  const boundedMs = Math.max(5_000, Math.min(25_000, Number(timeoutMs) || (cfgTimeout > 0 ? Math.min(20_000, cfgTimeout) : 15_000)));
  const runner = invokePreflight || (opts => runCliPreflightCheck({ ...opts, hermes, timeoutMs: boundedMs, onChild }));

  try {
    await runner({ model, reasoning });
    return { ok: true, usedModel: model, switchedFrom: null, classification: null, note: null };
  } catch (err) {
    const firstClass = classifyHermesFailure(err);
    const shortErr = firstClass.message.slice(0, 140);
    if (model != null && firstClass.shouldSwitchToDefault) {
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
          classification: defClass,
          note: `Hermes preflight failed [${defClass.label}] after fallback (${defClass.message.slice(0, 140)}) — falling back to multimodal heuristic scorer.`,
        };
      }
    }
    return {
      ok: false,
      usedModel: null,
      switchedFrom: model,
      classification: firstClass,
      note: `Hermes preflight failed [${firstClass.label}] (${shortErr}) — falling back to multimodal heuristic scorer.`,
    };
  }
}
