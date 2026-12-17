import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../../server/app.js';
import { closeDb, getDb } from '../../server/db/connection.js';
import * as hermesBarrel from '../../server/hermes.js';
import { handleMcpRequest } from '../../server/mcp/protocol.js';
import { dispatchCloudBurstRender } from '../../server/mcp/tools-cloud.js';
import { PROJECT_ROOT } from '../../server/paths.js';
import * as pipelineBarrel from '../../server/pipeline.js';
import { installPluginFromRegistry, verifyEd25519Signature } from '../../server/plugins/registry.js';

function withTempEnv(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-p4-'));
  const prev = { ...process.env };
  process.env.CLIPSMITH_DATA_DIR = dir;
  process.env.CLIPSMITH_DB_PATH = path.join(dir, 'test.db');
  process.env.CLIPSMITH_ALLOW_PRIVATE_URLS = 'true';
  return Promise.resolve().then(() => fn(dir)).finally(() => {
    closeDb();
    for (const k of Object.keys(process.env)) { if (!(k in prev)) delete process.env[k]; }
    Object.assign(process.env, prev);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('Phase 4 Ed25519 signed plugin marketplace installs verified plugins and rejects tampered artifacts', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
  const pluginCode = Buffer.from('export default { hooks: { pre_score(c) { return { ...c, fromMarket: true }; } } };', 'utf8');
  const sig = crypto.sign(null, pluginCode, privateKey).toString('base64');

  assert.equal(verifyEd25519Signature(pluginCode, sig, pubPem), true);
  assert.equal(verifyEd25519Signature(Buffer.from('tampered'), sig, pubPem), false);

  await withTempEnv(async dir => {
    const plugDir = path.join(dir, 'market-plugins');
    const regUrl = 'https://198.51.100.77/index.json';
    const binUrl = 'https://198.51.100.77/demo.mjs';
    const mockFetch = async url => {
      if (url === regUrl) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            publicKey: pubPem,
            plugins: [{ name: 'demo-hook', version: '1.0.0', url: binUrl, signature: sig }],
          }),
        };
      }
      return { ok: true, status: 200, arrayBuffer: async () => pluginCode };
    };

    const res = await installPluginFromRegistry({ nameVersion: 'demo-hook@1.0.0', pluginDir: plugDir, indexUrl: regUrl, fetchFn: mockFetch });
    assert.equal(res.ok, true);
    assert.ok(fs.existsSync(path.join(plugDir, 'demo-hook', 'plugin.json')));

    await assert.rejects(() => installPluginFromRegistry({
      nameVersion: 'demo-hook@1.0.0',
      pluginDir: plugDir,
      indexUrl: regUrl,
      fetchFn: async url => (url === regUrl ? mockFetch(url) : { ok: true, status: 200, arrayBuffer: async () => Buffer.from('evil') }),
    }), /signature verification failed/i);
  });
});

test('Phase 4 API keys, RBAC members, Cloud GPU Burst MCP tool, and CI/pre-commit gates verify', async () => {
  assert.ok(typeof hermesBarrel.rerankCandidates === 'function');
  assert.ok(typeof hermesBarrel.extractCreatorSignalsFromTranscript === 'function');
  assert.ok(typeof pipelineBarrel.dubClipMultilingual === 'function');
  assert.ok(typeof pipelineBarrel.detectSportsMoments === 'function');
  assert.ok(fs.existsSync(path.join(PROJECT_ROOT, '.husky', 'pre-commit')));

  await assert.rejects(() => dispatchCloudBurstRender({ clips: ['c1'] }), /disabled/i);
  process.env.CLIPSMITH_CLOUD_BURST_ENABLED = '1';
  process.env.CLIPSMITH_CLOUD_API_KEY = 'rk_test';
  try {
    const burst = await dispatchCloudBurstRender({
      clips: ['c1', 'c2'],
      fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ id: 'rp_123' }) }),
    });
    assert.equal(burst.remoteJobId, 'rp_123');
    assert.equal(burst.dispatchedClips, 2);
  } finally {
    delete process.env.CLIPSMITH_CLOUD_BURST_ENABLED;
    delete process.env.CLIPSMITH_CLOUD_API_KEY;
  }

  await withTempEnv(async () => {
    const db = getDb(process.env.CLIPSMITH_DB_PATH);
    const app = createApp({ db });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const port = app.address().port;
    try {
      const issued = await (await fetch(`http://127.0.0.1:${port}/api/api-keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Deploy Token', role: 'publisher' }),
      })).json();
      assert.ok(issued.token.startsWith('csk_'));
      assert.equal(issued.key.role, 'publisher');

      const tools = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { db });
      assert.ok(tools.result.tools.some(t => t.name === 'burst_render'));
    } finally {
      await new Promise(r => app.close(r));
    }
  });
});
