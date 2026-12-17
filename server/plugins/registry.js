import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../config.js';
import { getDataDirs } from '../paths.js';
import { isPathInside } from '../infra/fs-ops.js';
import { assertPublicSourceUrl } from '../infra/url-guard.js';
import { loadPlugins } from './manager.js';

export function verifyEd25519Signature(payloadBytes, signature, publicKeyPem) {
  if (!publicKeyPem || !signature) return false;
  try {
    const raw = Buffer.isBuffer(payloadBytes) ? payloadBytes : Buffer.from(payloadBytes);
    const sigStr = String(signature).trim();
    const sigBuf = /^[0-9a-f]+$/i.test(sigStr) && sigStr.length >= 128
      ? Buffer.from(sigStr, 'hex')
      : Buffer.from(sigStr, 'base64');
    return crypto.verify(null, raw, publicKeyPem, sigBuf);
  } catch {
    return false;
  }
}

export async function fetchPluginRegistry({ indexUrl = null, fetchFn = fetch } = {}) {
  const cfg = getConfig().pluginRegistry;
  const target = String(indexUrl || cfg.indexUrl || '').trim();
  await assertPublicSourceUrl(target, { allowPrivate: getConfig().server.allowPrivateUrls });
  const res = await fetchFn(target, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Plugin registry HTTP ${res.status}`);
  const body = await res.json();
  return {
    source: target,
    publicKey: body.publicKey || cfg.publicKeyPem || null,
    plugins: Array.isArray(body.plugins) ? body.plugins : [],
  };
}

export async function installPluginFromRegistry({
  nameVersion,
  pluginDir = null,
  indexUrl = null,
  publicKeyPem = null,
  fetchFn = fetch,
} = {}) {
  const [rawName, rawVersion] = String(nameVersion || '').trim().split('@');
  if (!rawName || !/^[a-z0-9._-]+$/i.test(rawName)) {
    throw new Error('Invalid plugin identifier; expected <name>[@<version>].');
  }
  const reg = await fetchPluginRegistry({ indexUrl, fetchFn });
  const match = reg.plugins.find(p => p.name === rawName && (!rawVersion || p.version === rawVersion));
  if (!match) throw new Error(`Plugin "${nameVersion}" not found in registry.`);

  await assertPublicSourceUrl(match.url, { allowPrivate: getConfig().server.allowPrivateUrls });
  const binRes = await fetchFn(match.url, { signal: AbortSignal.timeout(20_000) });
  if (!binRes.ok) throw new Error(`Download failed (${binRes.status}) for ${match.url}`);
  const buf = Buffer.from(await binRes.arrayBuffer());

  const pubKey = publicKeyPem || reg.publicKey;
  if (pubKey || match.signature) {
    if (!verifyEd25519Signature(buf, match.signature, pubKey)) {
      throw new Error(`Ed25519 signature verification failed for ${match.name}@${match.version}`);
    }
  }
  if (match.sha256) {
    const digest = crypto.createHash('sha256').update(buf).digest('hex');
    if (digest !== String(match.sha256).toLowerCase()) {
      throw new Error(`SHA-256 mismatch for ${match.name}@${match.version}`);
    }
  }

  const rootDir = path.resolve(pluginDir || getConfig().server.pluginDir || path.join(getDataDirs().dataDir, 'plugins'));
  const destDir = path.resolve(rootDir, match.name);
  if (!isPathInside(destDir, rootDir)) throw new Error('Unsafe plugin install destination.');
  fs.mkdirSync(destDir, { recursive: true });

  const isWasm = match.runtime === 'wasm' || match.sandbox === 'wasm' || String(match.url).endsWith('.wasm');
  const entry = isWasm ? 'plugin.wasm' : 'index.mjs';
  fs.writeFileSync(path.join(destDir, entry), buf);
  fs.writeFileSync(path.join(destDir, 'plugin.json'), JSON.stringify({
    name: match.name,
    version: match.version || '1.0.0',
    sandbox: isWasm ? 'wasm' : undefined,
    entry,
    capabilities: match.capabilities || ['registry'],
  }, null, 2));

  await loadPlugins({ force: true, pluginDir: rootDir });
  return { ok: true, name: match.name, version: match.version || '1.0.0', path: destDir };
}
