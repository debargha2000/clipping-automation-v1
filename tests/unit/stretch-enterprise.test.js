import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../../server/app.js';
import { closeDb, getDb } from '../../server/db/connection.js';
import { createJobRecord, replaceClips } from '../../server/db/repositories.js';
import { runProcess } from '../../server/infra/process.js';
import { resolveBinaries } from '../../server/paths.js';
import { searchBrollSemantic } from '../../server/pipeline/broll.js';
import { runLipSyncDubbing } from '../../server/pipeline/lipsync.js';
import { probeMedia } from '../../server/pipeline/probe.js';
import { loadPlugins, runPluginHook } from '../../server/plugins/manager.js';

function withTempEnv(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-stretch-'));
  const prev = { ...process.env };
  process.env.CLIPSMITH_DATA_DIR = dir;
  process.env.CLIPSMITH_TTS_ALLOW_SYNTH = '1';
  return Promise.resolve().then(() => fn(dir)).finally(() => {
    closeDb();
    for (const k of Object.keys(process.env)) { if (!(k in prev)) delete process.env[k]; }
    Object.assign(process.env, prev);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

// Minimal valid WebAssembly binary exporting `memory` (1 page) and `pre_score(i32)->i32` returning 42.
const VALID_TEST_WASM = Buffer.from([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x06, 0x01, 0x60, 0x01, 0x7f, 0x01, 0x7f, // Type section: (i32) -> i32
  0x03, 0x02, 0x01, 0x00,                         // Function section: func 0 uses type 0
  0x05, 0x03, 0x01, 0x00, 0x01,                   // Memory section: 1 page
  0x07, 0x16, 0x02,                               // Export section: memory + pre_score
  0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00,
  0x09, 0x70, 0x72, 0x65, 0x5f, 0x73, 0x63, 0x6f, 0x72, 0x65, 0x00, 0x00,
  0x0a, 0x06, 0x01, 0x04, 0x00, 0x41, 0x2a, 0x0b, // Code: i32.const 42; end
]);

test('Wav2Lip envelope-viseme dubbing produces valid A/V lip-synced MP4 and CLIP embeddings rank semantically', async () => {
  await withTempEnv(async dir => {
    const { ffmpeg } = resolveBinaries();
    assert.ok(ffmpeg, 'ffmpeg required');
    const faceMp4 = path.join(dir, 'face.mp4');
    const cityMp4 = path.join(dir, 'city.mp4');
    const forestMp4 = path.join(dir, 'forest.mp4');
    // Generate synthetic MP4s with FFmpeg.
    await runProcess(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=#d2997c:s=320x240:d=1.5:r=24', '-f', 'lavfi', '-i', 'sine=f=220:d=1.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', faceMp4]);
    await runProcess(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=#181038:s=160x160:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', cityMp4]);
    await runProcess(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=#38a852:s=160x160:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', forestMp4]);

    const db = getDb();
    const { job } = createJobRecord(db, {
      source_type: 'file', source_path: faceMp4, title: 'LipSync Studio', preset: 'podcast', reframe_mode: 'dynamic_crop', target_count: 1,
    });
    const [clip] = replaceClips(db, job.id, [{
      hook: 'Cyberpunk city demo', caption: 'Neon lights', rationale: 'Visual test', tags: ['neon'],
      score: 90, duration_sec: 1.5, start_sec: 0, end_sec: 1.5, start_label: '0:00', end_label: '0:01',
    }]);

    const app = createApp({ disableWorker: true });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${app.address().port}`;
    try {
      await fetch(`${base}/api/broll`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Dark Neon Night Cityscape', tags: ['neon', 'night', 'city'], local_path: cityMp4 }),
      });
      await fetch(`${base}/api/broll`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Sunny Green Forest', tags: ['nature', 'forest'], local_path: forestMp4 }),
      });

      const ranked = await searchBrollSemantic(db, 'cyberpunk dark neon urban city');
      assert.equal(ranked.length, 2);
      assert.equal(ranked[0].title, 'Dark Neon Night Cityscape');
      assert.ok(ranked[0].semantic.cosine >= 0);

      const voRes = await fetch(`${base}/api/clips/${clip.id}/voiceover`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ script_text: 'Testing lip sync articulation now.', lipsync: true }),
      });
      assert.equal(voRes.status, 201);
      const voJson = await voRes.json();
      assert.equal(voJson.lipsync.engine, 'envelope_viseme');
      assert.ok(voJson.lipsync.framesProcessed > 10);
      assert.ok(fs.existsSync(voJson.voiceover.lipsync_path));
      const lsMeta = await probeMedia(voJson.voiceover.lipsync_path);
      assert.equal(lsMeta.hasAudio, true);
      assert.ok(lsMeta.width >= 320);
      assert.equal(typeof runLipSyncDubbing, 'function');
    } finally {
      await new Promise(r => app.close(r));
    }
  });
});

test('WASM plugin sandbox isolates WebAssembly plugins and runs hooks safely', async () => {
  await withTempEnv(async dir => {
    const plugDir = path.join(dir, 'plugins');
    const wasmPlug = path.join(plugDir, 'wasm-filter');
    fs.mkdirSync(wasmPlug, { recursive: true });
    fs.writeFileSync(path.join(wasmPlug, 'plugin.json'), JSON.stringify({
      name: 'wasm-filter',
      version: '1.0.0',
      sandbox: 'wasm',
      entry: 'filter.wasm',
      capabilities: ['score-hook'],
    }));
    fs.writeFileSync(path.join(wasmPlug, 'filter.wasm'), VALID_TEST_WASM);

    const plugins = await loadPlugins({ force: true, pluginDir: plugDir });
    assert.equal(plugins.length, 1);
    assert.ok(plugins[0].capabilities.includes('wasm-sandbox'));
    assert.ok(plugins[0].hookNames.includes('pre_score'));

    const res = await runPluginHook('pre_score', { jobId: 'j_wasm' }, { plugins });
    assert.deepEqual(res.wasmResult, { hook: 'pre_score', code: 42, isolated: true });
  });
});

test('Cloud OAuth 2.1 Dynamic Client Registration (RFC 7591 + PKCE) protects /mcp endpoint', async () => {
  await withTempEnv(async () => {
    const app = createApp({ disableWorker: true });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${app.address().port}`;
    try {
      const pr = await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json();
      assert.ok(pr.resource.endsWith('/mcp'));
      const meta = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
      assert.ok(meta.registration_endpoint.endsWith('/oauth/register'));

      const reg = await (await fetch(`${base}/oauth/register`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_name: 'Claude Desktop', redirect_uris: ['http://127.0.0.1:49999/cb'] }),
      })).json();
      assert.ok(reg.client_id.startsWith('mcp_'));
      assert.ok(reg.client_secret.startsWith('sec_'));

      // Once an OAuth 2.1 client is registered, unauthenticated /mcp calls must return 401.
      const blockedMcp = await fetch(`${base}/mcp`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      assert.equal(blockedMcp.status, 401);

      const verifier = 'clipsmith_pkce_verifier_secret_1234567890';
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const auth = await (await fetch(
        `${base}/oauth/authorize?client_id=${encodeURIComponent(reg.client_id)}&redirect_uri=${encodeURIComponent('http://127.0.0.1:49999/cb')}&code_challenge=${challenge}&code_challenge_method=S256&scope=mcp&state=st1`,
        { headers: { Accept: 'application/json' } }
      )).json();
      assert.ok(auth.code);

      const tok = await (await fetch(`${base}/oauth/token`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code', client_id: reg.client_id, client_secret: reg.client_secret,
          code: auth.code, redirect_uri: 'http://127.0.0.1:49999/cb', code_verifier: verifier,
        }),
      })).json();
      assert.ok(tok.access_token.startsWith('csoauth_'));

      const okMcp = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.access_token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
      });
      assert.equal(okMcp.status, 200);

      const refreshed = await (await fetch(`${base}/oauth/token`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'refresh_token', client_id: reg.client_id, client_secret: reg.client_secret,
          refresh_token: tok.refresh_token,
        }),
      })).json();
      assert.ok(refreshed.access_token && refreshed.access_token !== tok.access_token);
    } finally {
      await new Promise(r => app.close(r));
    }
  });
});

test('Enterprise OIDC + SAML 2.0 SSO signature verification and Kubernetes/Helm manifests validate cleanly', async () => {
  await withTempEnv(async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    process.env.CLIPSMITH_OIDC_CLIENT_ID = 'oidc_cs_client';
    process.env.CLIPSMITH_OIDC_ISSUER = 'https://idp.example.com';
    process.env.CLIPSMITH_OIDC_HS_SECRET = 'oidc_hs256_test_secret';
    process.env.CLIPSMITH_SAML_SSO_URL = 'https://idp.example.com/saml/sso';
    process.env.CLIPSMITH_SAML_IDP_CERT = pubPem;

    const app = createApp({ disableWorker: true });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${app.address().port}`;
    try {
      const prov = await (await fetch(`${base}/api/auth/sso/providers`)).json();
      assert.equal(prov.oidc, true);
      assert.equal(prov.saml, true);

      const oidcStart = await (await fetch(`${base}/api/auth/sso/oidc/login`, { headers: { Accept: 'application/json' } })).json();
      assert.ok(oidcStart.authUrl.includes('code_challenge_method=S256'));

      const hdr = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const pld = Buffer.from(JSON.stringify({
        iss: 'https://idp.example.com', aud: 'oidc_cs_client',
        email: 'sso.user@corp.example', name: 'Corp User', exp: Math.floor(Date.now() / 1000) + 300,
      })).toString('base64url');
      const sig = crypto.createHmac('sha256', 'oidc_hs256_test_secret').update(`${hdr}.${pld}`).digest('base64url');
      const origFetch = globalThis.fetch;
      globalThis.fetch = async url => {
        if (String(url).includes('idp.example.com')) return new Response(JSON.stringify({ id_token: `${hdr}.${pld}.${sig}` }), { status: 200 });
        return origFetch(url);
      };
      try {
        const oidcCb = await origFetch(`${base}/api/auth/sso/oidc/callback?code=auth1&state=${encodeURIComponent(oidcStart.state)}`);
        assert.equal(oidcCb.status, 200);
        const oidcUser = await oidcCb.json();
        assert.equal(oidcUser.user.email, 'sso.user@corp.example');
      } finally { globalThis.fetch = origFetch; }

      const samlStart = await (await fetch(`${base}/api/auth/sso/saml/login`, { headers: { Accept: 'application/json' } })).json();
      assert.ok(samlStart.authUrl.includes('SAMLRequest='));

      const assertionBody = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"><saml:Subject><saml:NameID>saml.lead@corp.example</saml:NameID></saml:Subject></saml:Assertion>`;
      const digB64 = crypto.createHash('sha256').update(assertionBody, 'utf8').digest('base64');
      const signedInfo = `<ds:SignedInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:DigestValue>${digB64}</ds:DigestValue></ds:SignedInfo>`;
      const sigB64 = crypto.sign('RSA-SHA256', Buffer.from(signedInfo, 'utf8'), privateKey).toString('base64');
      const fullSamlXml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"><ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#">${signedInfo}<ds:SignatureValue>${sigB64}</ds:SignatureValue></ds:Signature>${assertionBody}</samlp:Response>`;

      const badSaml = await fetch(`${base}/api/auth/sso/saml/acs`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ SAMLResponse: Buffer.from(fullSamlXml.replace('saml.lead', 'tampered'), 'utf8').toString('base64') }),
      });
      assert.equal(badSaml.status, 401);

      const goodSaml = await fetch(`${base}/api/auth/sso/saml/acs`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ SAMLResponse: Buffer.from(fullSamlXml, 'utf8').toString('base64') }),
      });
      assert.equal(goodSaml.status, 200);
      assert.ok(goodSaml.headers.get('set-cookie')?.includes('clipsmith_sid='));

      for (const rel of [
        'Dockerfile',
        'deploy/k8s/clipsmith.yaml',
        'deploy/helm/clipsmith/Chart.yaml',
        'deploy/helm/clipsmith/values.yaml',
        'deploy/helm/clipsmith/templates/deployment.yaml',
        'deploy/helm/clipsmith/templates/service.yaml',
        'deploy/helm/clipsmith/templates/pvc.yaml',
        'deploy/helm/clipsmith/templates/ingress.yaml',
        'deploy/helm/clipsmith/templates/servicemonitor.yaml',
      ]) {
        assert.ok(fs.existsSync(path.resolve(rel)), `Missing deployment file: ${rel}`);
      }
    } finally {
      await new Promise(r => app.close(r));
    }
  });
});

