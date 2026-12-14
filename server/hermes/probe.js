import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { resolveBinaries } from '../paths.js';
import { listHermesModelsWithCaps, resolveModelReasoningCaps } from './capabilities.js';

let _cachedHermesProbe = null;
let _cachedHermesAt = 0;
let _probePromise = null;

export function getCachedHermesProbe() {
  return _cachedHermesProbe;
}

export function invalidateHermesProbe() {
  _cachedHermesAt = 0;
}

async function runHermesProbeNow(hermes) {
  let version = null;
  let model = null;
  let provider = null;
  let healthy = false;
  let statusText = '';

  try {
    const verRes = await runProcess(hermes, ['--version'], { timeoutMs: 0 });
    const verLine = (verRes.stdout || verRes.stderr).split(/\r?\n/).find(l => /Hermes Agent/i.test(l));
    version = verLine ? verLine.trim() : null;
  } catch (err) {
    statusText = err.message;
  }

  try {
    const stRes = await runProcess(hermes, ['status'], { timeoutMs: 0 });
    const combined = `${stRes.stdout}\n${stRes.stderr}`;
    const mMatch = combined.match(/Model:\s*(.+)/i);
    const pMatch = combined.match(/Provider:\s*(.+)/i);
    if (mMatch) model = mMatch[1].trim();
    if (pMatch) provider = pMatch[1].trim();
    healthy = stRes.code === 0 && Boolean(version || model);
    statusText = healthy ? 'Hermes CLI ready' : (combined.trim().slice(0, 300) || statusText);
  } catch (err) {
    statusText = err.message;
  }

  const cfgModel = getConfig().hermes.model;
  const activeModel = model || cfgModel;
  _cachedHermesProbe = {
    installed: true,
    healthy,
    binary: hermes,
    version,
    model: activeModel,
    provider: provider || getConfig().hermes.provider,
    reasoningCaps: resolveModelReasoningCaps(activeModel),
    models: listHermesModelsWithCaps(activeModel),
    statusText,
    probing: false,
  };
  _cachedHermesAt = Date.now();
  return _cachedHermesProbe;
}

export async function probeHermesCli({ force = false, wait = false } = {}) {
  const { hermes } = resolveBinaries();
  if (!hermes) {
    _cachedHermesProbe = {
      installed: false,
      healthy: false,
      binary: null,
      version: null,
      model: null,
      provider: null,
      reasoningCaps: resolveModelReasoningCaps(null),
      models: [],
      statusText: 'Hermes CLI binary not found on PATH or standard install locations.',
      probing: false,
    };
    _cachedHermesAt = Date.now();
    return _cachedHermesProbe;
  }

  const ttlMs = _cachedHermesProbe?.model ? 5 * 60 * 1000 : 15 * 1000;
  const isFresh = _cachedHermesProbe && Date.now() - _cachedHermesAt < ttlMs;
  if (!force && isFresh) return _cachedHermesProbe;

  if (!_probePromise) {
    _probePromise = runHermesProbeNow(hermes).finally(() => {
      _probePromise = null;
    });
  }
  if (wait) return _probePromise;

  const { model, provider } = getConfig().hermes;
  return (
    _cachedHermesProbe || {
      installed: true,
      healthy: false,
      binary: hermes,
      version: 'Hermes Agent CLI detected',
      model,
      provider,
      reasoningCaps: resolveModelReasoningCaps(model),
      models: listHermesModelsWithCaps(model),
      statusText: 'Checking Hermes CLI status in background…',
      probing: true,
    }
  );
}
