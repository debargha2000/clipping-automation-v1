import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ALL_REASONING_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export const VALID_REASONING_SET = new Set(ALL_REASONING_LEVELS);
const DEFAULT_EFFORTS = ['low', 'medium', 'high'];

let _catalogCache = null;
let _catalogAt = 0;

function candidateHermesHomes(env = process.env) {
  if (env !== process.env && env.HERMES_HOME) return [env.HERMES_HOME];
  const dirs = [];
  if (env.HERMES_HOME) dirs.push(env.HERMES_HOME);
  if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'hermes'));
  dirs.push(path.join(os.homedir(), '.hermes'));
  return [...new Set(dirs)];
}

function loadProviderAndFreeMeta(homes) {
  const providersByModel = new Map();
  const tiersByModel = new Map();
  for (const home of homes) {
    const recPath = path.join(home, 'cache', 'nous_recommended_cache.json');
    if (fs.existsSync(recPath)) {
      try {
        const rec = JSON.parse(fs.readFileSync(recPath, 'utf8'));
        for (const blk of Object.values(rec || {})) {
          const d = blk?.data || {};
          for (const item of d.freeRecommendedModels || []) {
            if (item?.modelName) tiersByModel.set(item.modelName, 'free');
          }
          if (d.freeRecommendedVisionModel?.modelName) {
            tiersByModel.set(d.freeRecommendedVisionModel.modelName, 'free');
          }
          for (const item of d.paidRecommendedModels || []) {
            if (item?.modelName && !tiersByModel.has(item.modelName)) tiersByModel.set(item.modelName, 'paid');
          }
        }
      } catch {}
    }
    const provPath = path.join(home, 'provider_models_cache.json');
    if (fs.existsSync(provPath)) {
      try {
        const pc = JSON.parse(fs.readFileSync(provPath, 'utf8'));
        for (const [provName, entry] of Object.entries(pc || {})) {
          const models = Array.isArray(entry) ? entry : (entry?.models || []);
          for (const rawId of models) {
            const id = typeof rawId === 'string' ? rawId : rawId?.id;
            if (!id) continue;
            providersByModel.set(id, provName);
            if (!tiersByModel.has(id)) tiersByModel.set(id, 'provider');
          }
        }
      } catch {}
    }
  }
  return { providersByModel, tiersByModel };
}

export function loadHermesCapabilitiesCatalog({ env = process.env, force = false } = {}) {
  const useCache = env === process.env;
  if (useCache && !force && _catalogCache && Date.now() - _catalogAt < 60_000) {
    return _catalogCache;
  }

  const homes = candidateHermesHomes(env);
  const { providersByModel, tiersByModel } = loadProviderAndFreeMeta(homes);
  const byModel = new Map();
  for (const home of homes) {
    const filePath = path.join(home, 'cache', 'reasoning_caps.json');
    if (!fs.existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      for (const providerBlock of Object.values(parsed || {})) {
        const caps = providerBlock?.caps;
        if (!caps || typeof caps !== 'object') continue;
        for (const [modelId, meta] of Object.entries(caps)) {
          if (!meta || typeof meta !== 'object') continue;
          const normalized = normalizeCapEntry(modelId, meta);
          normalized.provider = providersByModel.get(modelId) || null;
          normalized.tier = tiersByModel.get(modelId) || (/:free$/i.test(modelId) ? 'free' : 'paid');
          const prev = byModel.get(modelId);
          // Prefer entries listing explicit supported_efforts over null/unknown entries.
          if (!prev || (!prev.hasExplicitEfforts && normalized.hasExplicitEfforts)) {
            byModel.set(modelId, normalized);
          }
        }
      }
      if (byModel.size > 0) break;
    } catch {
      // Ignore corrupt cache files and continue to fallback defaults.
    }
  }

  // Ensure authenticated provider models (nvidia, openai-codex, etc.) and free recommended models are present even if absent from OpenRouter caps.
  for (const [modelId, provName] of providersByModel.entries()) {
    if (byModel.has(modelId)) continue;
    byModel.set(modelId, {
      model: modelId,
      supportsReasoning: true,
      mandatory: false,
      supportedEfforts: [...DEFAULT_EFFORTS],
      hasExplicitEfforts: false,
      supportsVision: /vl|vision|omni/i.test(modelId),
      provider: provName,
      tier: tiersByModel.get(modelId) || 'provider',
      source: 'provider_cache',
    });
  }
  for (const [modelId, tier] of tiersByModel.entries()) {
    if (tier !== 'free' || byModel.has(modelId)) continue;
    byModel.set(modelId, {
      model: modelId,
      supportsReasoning: true,
      mandatory: false,
      supportedEfforts: [...DEFAULT_EFFORTS],
      hasExplicitEfforts: false,
      supportsVision: false,
      provider: null,
      tier: 'free',
      source: 'recommended_cache',
    });
  }

  if (useCache) {
    _catalogCache = byModel;
    _catalogAt = Date.now();
  }
  return byModel;
}

function normalizeCapEntry(modelId, meta) {
  const supportsReasoning = meta.supports_reasoning !== false;
  const rawEfforts = Array.isArray(meta.supported_efforts) ? meta.supported_efforts : null;
  const hasExplicitEfforts = Boolean(rawEfforts && rawEfforts.length > 0);
  let supportedEfforts;

  if (!supportsReasoning) {
    supportedEfforts = ['none'];
  } else if (hasExplicitEfforts) {
    const clean = new Set(
      rawEfforts
        .map(v => String(v || '').trim().toLowerCase())
        .filter(v => VALID_REASONING_SET.has(v))
    );
    supportedEfforts = ALL_REASONING_LEVELS.filter(l => clean.has(l));
    if (supportedEfforts.length === 0) supportedEfforts = [...DEFAULT_EFFORTS];
  } else {
    supportedEfforts = [...DEFAULT_EFFORTS];
  }

  return {
    model: modelId,
    supportsReasoning,
    mandatory: Boolean(meta.mandatory),
    supportedEfforts,
    hasExplicitEfforts,
    supportsVision: Boolean(meta.supports_vision),
    source: 'cache',
  };
}

export function resolveModelReasoningCaps(modelName, catalog = null) {
  const clean = String(modelName || '').trim();
  const map = catalog instanceof Map ? catalog : loadHermesCapabilitiesCatalog();

  const findEntry = () => {
    if (!clean || map.size === 0) return null;
    if (map.has(clean)) return map.get(clean);
    const lower = clean.toLowerCase();
    for (const [k, v] of map.entries()) {
      if (k.toLowerCase() === lower || k.replace(/^~/, '').toLowerCase() === lower) return v;
    }
    const stripped = lower.replace(/:free$/, '');
    const tail = stripped.includes('/') ? stripped.split('/').pop() : stripped;
    for (const [k, v] of map.entries()) {
      const kl = k.replace(/^~/, '').toLowerCase().replace(/:free$/, '');
      if (kl === stripped || kl.endsWith(`/${tail}`)) return v;
    }
    return null;
  };

  const hit = findEntry();
  if (hit) {
    return {
      model: clean || hit.model,
      supportsReasoning: hit.supportsReasoning,
      mandatory: hit.mandatory,
      supportedEfforts: hit.supportedEfforts,
      supportsVision: hit.supportsVision,
      provider: hit.provider || null,
      tier: hit.tier || 'paid',
      source: hit.source || 'cache',
    };
  }

  return {
    model: clean || null,
    supportsReasoning: true,
    mandatory: false,
    supportedEfforts: [...DEFAULT_EFFORTS],
    supportsVision: false,
    provider: null,
    tier: 'paid',
    source: 'default',
  };
}

export function resolveModelProvider(modelName, catalog = null) {
  if (!modelName) return null;
  return resolveModelReasoningCaps(modelName, catalog).provider || null;
}

export function listHermesModelsWithCaps(activeModel = null, catalog = null, limit = 80) {
  const map = catalog instanceof Map ? catalog : loadHermesCapabilitiesCatalog();
  const out = [];
  const seen = new Set();

  const pushItem = (id, entry, overrideTier = null) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({
      id,
      supportsReasoning: entry.supportsReasoning,
      mandatory: entry.mandatory,
      supportedEfforts: entry.supportedEfforts,
      supportsVision: entry.supportsVision,
      ...(entry.provider ? { provider: entry.provider } : {}),
      tier: overrideTier || entry.tier || 'paid',
    });
  };

  if (activeModel) pushItem(activeModel, resolveModelReasoningCaps(activeModel, map), 'default');
  for (const [id, entry] of map.entries()) {
    if (!id.startsWith('~') && entry.tier === 'free') pushItem(id, entry);
  }
  for (const [id, entry] of map.entries()) {
    if (!id.startsWith('~') && entry.tier === 'provider') pushItem(id, entry);
  }
  for (const [id, entry] of map.entries()) {
    if (id.startsWith('~')) continue;
    pushItem(id, entry);
    if (out.length >= limit) break;
  }
  return out;
}
