import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getConfig } from '../config.js';
import { logger } from '../infra/logger.js';
import { loadWasmPluginModule } from './wasm-sandbox.js';

const VALID_HOOK_POINTS = new Set(['pre_ingest', 'post_transcribe', 'pre_score', 'post_render', 'pre_publish']);

let _loaded = null;

function resolvePluginDir() {
  const cfg = getConfig().server;
  return cfg.pluginDir || path.join(cfg.dataDir, 'plugins');
}

function validatePluginManifest(manifest, rawConfig = {}) {
  if (!manifest || typeof manifest.name !== 'string' || !manifest.name.trim()) {
    throw new Error('Plugin manifest requires a non-empty string "name"');
  }
  const resolvedConfig = {};
  const schema = manifest.configSchema && typeof manifest.configSchema === 'object' ? manifest.configSchema : {};
  for (const [key, spec] of Object.entries(schema)) {
    const val = rawConfig[key] !== undefined ? rawConfig[key] : (manifest.config?.[key] !== undefined ? manifest.config[key] : spec?.default);
    if (spec?.required && (val === undefined || val === null || val === '')) {
      throw new Error(`Plugin "${manifest.name}" missing required config key "${key}"`);
    }
    if (val !== undefined && spec?.type && typeof val !== spec.type && !(spec.type === 'integer' && Number.isInteger(val))) {
      throw new Error(`Plugin "${manifest.name}" config "${key}" expected ${spec.type}, got ${typeof val}`);
    }
    if (val !== undefined) resolvedConfig[key] = val;
  }
  const capabilities = Array.isArray(manifest.capabilities) ? manifest.capabilities.map(String) : [];
  return { resolvedConfig, capabilities };
}

async function loadPluginEntry(ent, dir) {
  let targetFile = null;
  let manifest = null;
  if (ent.isFile() && /\.(mjs|js)$/i.test(ent.name)) {
    targetFile = path.join(dir, ent.name);
  } else if (ent.isDirectory()) {
    const manPath = path.join(dir, ent.name, 'plugin.json');
    if (fs.existsSync(manPath)) {
      manifest = JSON.parse(fs.readFileSync(manPath, 'utf8'));
      const entry = String(manifest.entry || 'index.mjs');
      const cand = path.resolve(dir, ent.name, entry);
      if (!cand.startsWith(path.resolve(dir, ent.name))) throw new Error('Plugin manifest entry escapes plugin directory');
      targetFile = cand;
    } else {
      targetFile = ['index.mjs', 'index.js', 'plugin.mjs', 'plugin.js'].map(f => path.join(dir, ent.name, f)).find(f => fs.existsSync(f)) || null;
    }
  }
  if (!targetFile || !fs.existsSync(targetFile)) return null;
  if (manifest?.sandbox === 'wasm' || /\.wasm$/i.test(targetFile)) {
    const merged = manifest || { name: ent.name, version: '1.0.0', capabilities: ['wasm-sandbox'] };
    const { resolvedConfig, capabilities } = validatePluginManifest(merged, merged.config || {});
    const wasmHooks = await loadWasmPluginModule(targetFile, merged);
    return {
      name: merged.name.slice(0, 80),
      version: String(merged.version || '1.0.0').slice(0, 32),
      description: String(merged.description || 'WASM sandboxed plugin').slice(0, 200),
      capabilities: [...new Set([...capabilities, 'wasm-sandbox'])],
      configSchema: merged.configSchema || {},
      config: resolvedConfig,
      hookNames: Object.keys(wasmHooks),
      hooks: wasmHooks,
      sourceFile: targetFile,
      error: null,
    };
  }
  const mod = await import(`${pathToFileURL(targetFile).href}?t=${Date.now()}`);
  const def = mod?.default || mod?.plugin || mod;
  const merged = manifest ? { ...def, ...manifest, hooks: def?.hooks || {} } : def;
  const { resolvedConfig, capabilities } = validatePluginManifest(merged, def?.config || {});
  const hooks = {};
  for (const [k, fn] of Object.entries(merged.hooks || {})) {
    if (VALID_HOOK_POINTS.has(k) && typeof fn === 'function') hooks[k] = fn;
  }
  return {
    name: merged.name.slice(0, 80),
    version: String(merged.version || '1.0.0').slice(0, 32),
    description: String(merged.description || '').slice(0, 200),
    capabilities,
    configSchema: merged.configSchema || {},
    config: resolvedConfig,
    hookNames: Object.keys(hooks),
    hooks,
    sourceFile: targetFile,
    error: null,
  };
}

export async function loadPlugins({ force = false, pluginDir = null } = {}) {
  if (!force && _loaded) return _loaded;
  const dir = path.resolve(pluginDir || resolvePluginDir());
  const plugins = [];
  if (fs.existsSync(dir)) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      try {
        const loaded = await loadPluginEntry(ent, dir);
        if (loaded) plugins.push(loaded);
      } catch (err) {
        logger.warn('plugins', `Failed loading plugin ${ent.name}`, { err });
        plugins.push({
          name: ent.name, version: '0.0.0', description: 'Failed to load',
          capabilities: [], configSchema: {}, config: {}, hookNames: [], hooks: {}, sourceFile: null,
          error: String(err?.message || err).slice(0, 200),
        });
      }
    }
  }
  if (!pluginDir) _loaded = plugins;
  return plugins;
}

export function listLoadedPlugins() {
  return (_loaded || []).map(p => ({
    name: p.name,
    version: p.version,
    description: p.description,
    capabilities: p.capabilities || [],
    hookNames: p.hookNames,
    error: p.error,
  }));
}

export async function runPluginHook(hookName, context, { plugins = null, timeoutMs = 5000 } = {}) {
  if (!VALID_HOOK_POINTS.has(hookName)) return context;
  const active = plugins || await loadPlugins();
  let cur = context;
  for (const plugin of active) {
    const fn = plugin.hooks?.[hookName];
    if (typeof fn !== 'function') continue;
    try {
      const next = await Promise.race([
        Promise.resolve(fn(cur, { pluginConfig: plugin.config || {}, capabilities: plugin.capabilities || [] })),
        new Promise((_, rej) => setTimeout(() => rej(new Error(`Plugin ${plugin.name} hook ${hookName} timed out`)), timeoutMs).unref?.()),
      ]);
      if (next && typeof next === 'object' && !Array.isArray(next)) cur = next;
    } catch (err) {
      if (err?.fatal || err?.statusCode) throw err;
      logger.warn('plugins', `Hook ${hookName} error in ${plugin.name}`, { err });
    }
  }
  return cur;
}
