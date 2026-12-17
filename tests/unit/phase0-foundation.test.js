import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { createApp } from '../../server/app.js';
import { getConfig } from '../../server/config.js';
import { closeDb, getDb } from '../../server/db/connection.js';
import { createWebhook, deliverWebhookEvent, listDeadLetterDeliveries, retryDeadLetterDelivery } from '../../server/infra/webhooks.js';
import { computeFramePHash, extractPixelsFromPNG, hammingDistance } from '../../server/pipeline/perceptual-hash.js';
import { benchmarkFraming } from '../../scripts/benchmark-framing.mjs';
import { buildPythonSdk, buildTypeScriptSdk } from '../../scripts/generate-sdk.mjs';

function makeSolidOrGradientPng32(gradientMode) {
  const w = 32;
  const h = 32;
  const raw = Buffer.alloc((1 + w) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0; // filter None
    for (let x = 0; x < w; x++) {
      raw[y * (w + 1) + 1 + x] = gradientMode === 'horizontal'
        ? Math.round((x / 31) * 255)
        : Math.round(((31 - y) / 31) * 255);
    }
  }
  const chunk = (type, data) => {
    const buf = Buffer.alloc(12 + data.length);
    buf.writeUInt32BE(data.length, 0);
    buf.write(type, 4, 4, 'ascii');
    data.copy(buf, 8);
    return buf;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // 8-bit grayscale
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

test('Phase 0 config parses CLIPSMITH_* floats and extended Phase 0-4 sections without typos', () => {
  const cfg = getConfig({
    CLIPSMITH_RENDER_QA_SILENCE_STRICT: '0',
    CLIPSMITH_MIN_SPEAKER_DUR: '2.5',
    CLIPSMITH_CROP_SMOOTHING: '0.75',
    CLIPSMITH_WEBCAM_CORNER_THRESH: '0.2',
    CLIPSMITH_WEBHOOK_RETRY_MAX: '7',
    CLIPSMITH_WEBHOOK_BACKOFF_BASE_MS: '5000',
    CLIPSMITH_WATCH_INTERVAL_MS: '60000',
    CLIPSMITH_WATCH_BACKLOG: 'all',
    CLIPSMITH_DUBBING: '1',
    CLIPSMITH_DUB_LANGS: 'es,hi,ja',
    CLIPSMITH_CLOUD_BURST_ENABLED: '1',
  });
  assert.equal(cfg.media.renderQaSilenceStrict, false);
  assert.equal(cfg.media.speakerAwareCrop.minSpeakerDurationSec, 2.5);
  assert.equal(cfg.media.speakerAwareCrop.cropSmoothingSec, 0.75);
  assert.equal(cfg.media.webcamDetection.cornerThreshold, 0.2);
  assert.equal(cfg.webhooks.retryMax, 7);
  assert.equal(cfg.webhooks.backoffBaseMs, 5000);
  assert.equal(cfg.watch.intervalMs, 60000);
  assert.equal(cfg.watch.backlog, 'all');
  assert.equal(cfg.dubbing.enabled, true);
  assert.deepEqual(cfg.dubbing.targetLanguages, ['es', 'hi', 'ja']);
  assert.equal(cfg.cloud.burstEnabled, true);
});

test('Phase 0 pHash decodes real PNG scanlines and separates distinct textures', () => {
  const pngA = makeSolidOrGradientPng32('horizontal');
  const pngB = makeSolidOrGradientPng32('vertical');
  const pxA = extractPixelsFromPNG(pngA);
  assert.equal(pxA.length, 32 * 32);
  assert.ok(pxA[31] > pxA[0]);

  const hA = computeFramePHash(pngA, extractPixelsFromPNG);
  const hB = computeFramePHash(pngB, extractPixelsFromPNG);
  assert.equal(hammingDistance(hA, hA), 0);
  assert.ok(hammingDistance(hA, hB) >= 8, `Expected distinct pHash distance, got ${hammingDistance(hA, hB)}`);
});

test('Phase 0 /api/health returns real checks & counts, and webhooks expose dead-letter retry', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-p0-'));
  const prev = { ...process.env };
  process.env.CLIPSMITH_DATA_DIR = dir;
  process.env.CLIPSMITH_DB_PATH = path.join(dir, 'test.db');
  process.env.CLIPSMITH_ALLOW_PRIVATE_URLS = 'true';
  try {
    const app = createApp({ dbPath: process.env.CLIPSMITH_DB_PATH, disableWorker: true });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const port = app.address().port;
    try {
      const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
      assert.ok(['healthy', 'degraded', 'unhealthy'].includes(health.status));
      assert.equal(health.checks.db.ok, true);
      assert.equal(health.checks.fs.ok, true);
      assert.equal(typeof health.checks.fs.freeBytes, 'number');
      assert.equal(typeof health.counts.jobs, 'number');

      const db = getDb();
      const wh = await createWebhook(db, { name: 'DL', url: 'http://198.51.100.30/hook' });
      const row = db.prepare('SELECT * FROM webhooks WHERE id = ?').get(wh.id);
      const dl = await deliverWebhookEvent(db, row, { id: 'e1', type: 'job:completed', payload: {} }, {
        fetchFn: async () => ({ ok: false, status: 410 }),
      });
      assert.equal(dl.status, 'dead_letter');
      assert.equal(listDeadLetterDeliveries(db).length, 1);

      const retried = await retryDeadLetterDelivery(db, dl.id, { fetchFn: async () => ({ ok: true, status: 200 }) });
      assert.equal(retried.status, 'delivered');
      assert.equal(listDeadLetterDeliveries(db).length, 0);
    } finally {
      await new Promise(r => app.close(r));
    }
  } finally {
    closeDb();
    for (const k of Object.keys(process.env)) { if (!(k in prev)) delete process.env[k]; }
    Object.assign(process.env, prev);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 0 OpenAPI SDK generators & framing benchmark emit valid outputs', () => {
  const sampleSpec = { paths: { '/api/health': { get: { summary: 'Health' } }, '/api/jobs/{id}/retry': { post: { summary: 'Retry' } } } };
  const ts = buildTypeScriptSdk(sampleSpec);
  const py = buildPythonSdk(sampleSpec);
  assert.ok(ts.includes('getHealth()'));
  assert.ok(ts.includes('postJobsByIdRetry(id: string'));
  assert.ok(py.includes('def get_health(self):'));
  const framing = benchmarkFraming();
  assert.equal(framing.ok, true);
  assert.ok(framing.meanIoU >= 0.85);
});
