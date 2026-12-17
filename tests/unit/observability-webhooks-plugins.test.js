import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../../server/app.js';
import { closeDb, getDb } from '../../server/db/connection.js';
import { emitDomainEvent, getRecentDomainEvents } from '../../server/infra/events.js';
import { logger } from '../../server/infra/logger.js';
import { createTraceContext, outboundTraceHeaders, withTraceContext } from '../../server/infra/trace.js';
import { createWebhook, deliverWebhookEvent, listWebhookDeliveries, processDueWebhookRetries, signWebhookPayload } from '../../server/infra/webhooks.js';
import { loadPlugins, runPluginHook } from '../../server/plugins/manager.js';

function withTempEnv(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-obs-test-'));
  const prev = { ...process.env };
  process.env.CLIPSMITH_DATA_DIR = dir;
  process.env.CLIPSMITH_DB_PATH = path.join(dir, 'test.db');
  return Promise.resolve().then(() => fn(dir)).finally(() => {
    closeDb();
    for (const k of Object.keys(process.env)) { if (!(k in prev)) delete process.env[k]; }
    Object.assign(process.env, prev);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('W3C traceparent propagates through AsyncLocalStorage and HTTP responses', async () => {
  const incomingTraceId = '4bf92f3577b34da6a3ce929d0e0e4736';
  const trace = createTraceContext({ incomingTraceparent: `00-${incomingTraceId}-00f067aa0ba902b7-01` });
  assert.equal(trace.traceId, incomingTraceId);

  await withTraceContext(trace, async () => {
    const headers = outboundTraceHeaders();
    assert.ok(headers.traceparent.startsWith(`00-${incomingTraceId}-`));
  });

  await withTempEnv(async () => {
    const app = createApp({ dbPath: process.env.CLIPSMITH_DB_PATH, disableWorker: true });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const port = app.address().port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
        headers: { traceparent: `00-${incomingTraceId}-00f067aa0ba902b7-01` },
      });
      assert.equal(res.status, 200);
      assert.ok(res.headers.get('traceparent')?.includes(incomingTraceId));
    } finally {
      await new Promise(r => app.close(r));
    }
  });
});

test('structured JSON logger attaches traceId and redacts bearer/token secrets', () => {
  const prevFormat = process.env.CLIPSMITH_LOG_FORMAT;
  const prevLevel = process.env.CLIPSMITH_LOG_LEVEL;
  const origWrite = process.stdout.write.bind(process.stdout);
  const captured = [];
  process.env.CLIPSMITH_LOG_FORMAT = 'json';
  process.env.CLIPSMITH_LOG_LEVEL = 'debug';
  process.stdout.write = chunk => { captured.push(String(chunk)); return true; };
  try {
    const ctx = createTraceContext();
    withTraceContext(ctx, () => {
      logger.info('test', 'Publishing Bearer secret_tok_987654321', { access_token: 'tok_value_abcdefg' });
    });
    assert.equal(captured.length, 1);
    const parsed = JSON.parse(captured[0]);
    assert.equal(parsed.trace_id, ctx.traceId);
    assert.ok(parsed.msg.includes('Bearer [REDACTED]'));
    assert.equal(parsed.access_token, '[REDACTED]');
  } finally {
    process.stdout.write = origWrite;
    if (prevFormat === undefined) delete process.env.CLIPSMITH_LOG_FORMAT; else process.env.CLIPSMITH_LOG_FORMAT = prevFormat;
    if (prevLevel === undefined) delete process.env.CLIPSMITH_LOG_LEVEL; else process.env.CLIPSMITH_LOG_LEVEL = prevLevel;
  }
});

test('/metrics Prometheus endpoint and /api/events SSE + JSON routes work', async () => {
  await withTempEnv(async () => {
    const app = createApp({ dbPath: process.env.CLIPSMITH_DB_PATH, disableWorker: true });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const port = app.address().port;
    try {
      emitDomainEvent('job:completed', { job_id: 'job_test_1', clips_generated: 3 });
      assert.ok(getRecentDomainEvents(5).some(e => e.type === 'job:completed' && e.payload.job_id === 'job_test_1'));

      const mRes = await fetch(`http://127.0.0.1:${port}/metrics`);
      assert.equal(mRes.status, 200);
      assert.ok(mRes.headers.get('content-type')?.includes('text/plain'));
      const metrics = await mRes.text();
      assert.ok(metrics.includes('clipsmith_http_requests_total'));
      assert.ok(metrics.includes('clipsmith_pipeline_queue'));

      const eJson = await fetch(`http://127.0.0.1:${port}/api/events?mode=json&limit=5`);
      assert.equal(eJson.status, 200);
      const eBody = await eJson.json();
      assert.ok(eBody.events.some(e => e.payload?.job_id === 'job_test_1'));

      const trRes = await (await fetch(`http://127.0.0.1:${port}/api/traces`)).json();
      assert.ok(Array.isArray(trRes.resourceSpans));
      assert.ok(trRes.resourceSpans[0].scopeSpans[0].spans.length >= 1);

      const ac = new AbortController();
      const sseRes = await fetch(`http://127.0.0.1:${port}/api/events`, { signal: ac.signal });
      assert.equal(sseRes.status, 200);
      assert.ok(sseRes.headers.get('content-type')?.includes('text/event-stream'));
      const reader = sseRes.body.getReader();
      emitDomainEvent('clip:rendered', { job_id: 'job_test_1', clip_id: 'c_sse' });
      let sseText = '';
      while (!sseText.includes('c_sse')) {
        const { value, done } = await reader.read();
        if (done) break;
        sseText += new TextDecoder().decode(value);
      }
      ac.abort();
      assert.ok(sseText.includes('event: clip:rendered'));
    } finally {
      await new Promise(r => app.close(r));
    }
  });
});

test('webhooks enforce SSRF validation, HMAC signatures, retry backoff, and dead_letter', async () => {
  await withTempEnv(async () => {
    const db = getDb();
    await assert.rejects(() => createWebhook(db, { name: 'Bad', url: 'http://127.0.0.1:9999/hook' }), /Private|loopback|blocked/i);

    process.env.CLIPSMITH_ALLOW_PRIVATE_URLS = 'true';
    const created = await createWebhook(db, { name: 'ClipDone', url: 'http://198.51.100.25/hook', secret: 'whsec_test_123', events: ['job:*'] });
    const row = db.prepare('SELECT * FROM webhooks WHERE id = ?').get(created.id);
    const evt = { id: 'evt_1', type: 'job:completed', timestamp: '2026-01-01T00:00:00.000Z', payload: { job_id: 'j1' } };

    let sentHeaders = null;
    let sentBody = null;
    const okRes = await deliverWebhookEvent(db, row, evt, {
      fetchFn: async (_url, init) => { sentHeaders = init.headers; sentBody = init.body; return { ok: true, status: 202 }; },
    });
    assert.equal(okRes.status, 'delivered');
    assert.ok(sentHeaders['X-ClipSmith-Signature']?.startsWith('t='));
    const ts = sentHeaders['X-ClipSmith-Signature'].match(/t=(\d+),v1=([a-f0-9]+)/);
    assert.equal(`t=${ts[1]},v1=${ts[2]}`, signWebhookPayload('whsec_test_123', ts[1], sentBody));

    const fail500 = await deliverWebhookEvent(db, row, evt, { fetchFn: async () => ({ ok: false, status: 503 }) });
    assert.equal(fail500.status, 'failed');
    assert.ok(fail500.nextRetryAt);

    db.prepare('UPDATE webhook_deliveries SET next_retry_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', fail500.id);
    const retries = await processDueWebhookRetries(db, { fetchFn: async () => ({ ok: true, status: 200 }) });
    assert.equal(retries.length, 1);
    assert.equal(retries[0].status, 'delivered');

    const fail400 = await deliverWebhookEvent(db, row, evt, { fetchFn: async () => ({ ok: false, status: 410 }) });
    assert.equal(fail400.status, 'dead_letter');
    assert.equal(listWebhookDeliveries(db, created.id).length, 4);
  });
});

test('plugin manager loads local directory plugins and isolates timeouts/errors', async () => {
  await withTempEnv(async dir => {
    const plugDir = path.join(dir, 'custom-plugins');
    fs.mkdirSync(plugDir, { recursive: true });
    process.env.CLIPSMITH_PLUGIN_DIR = plugDir;

    fs.writeFileSync(path.join(plugDir, 'tagger.mjs'), `
      export default {
        name: 'tagger-plugin',
        version: '1.2.0',
        hooks: {
          pre_score(ctx) { return { ...ctx, tagged: true }; },
          post_render() { throw new Error('nonfatal plugin failure'); }
        }
      };
    `, 'utf8');
    fs.writeFileSync(path.join(plugDir, 'slow.mjs'), `
      export default {
        name: 'slow-plugin',
        hooks: { pre_score() { return new Promise(() => {}); } }
      };
    `, 'utf8');

    const manifestPlug = path.join(plugDir, 'manifest-cap');
    fs.mkdirSync(manifestPlug, { recursive: true });
    fs.writeFileSync(path.join(manifestPlug, 'plugin.json'), JSON.stringify({
      name: 'manifest-cap',
      version: '2.0.0',
      entry: 'index.mjs',
      capabilities: ['tag-enrichment'],
      configSchema: { prefix: { type: 'string', required: true, default: '[PRO]' } },
    }));
    fs.writeFileSync(path.join(manifestPlug, 'index.mjs'), `
      export default {
        hooks: { pre_score(ctx, meta) { return { ...ctx, manifestPrefix: meta.pluginConfig.prefix }; } }
      };
    `, 'utf8');

    const plugins = await loadPlugins({ force: true, pluginDir: plugDir });
    assert.equal(plugins.length, 3);
    const out = await runPluginHook('pre_score', { jobId: 'j1' }, { plugins, timeoutMs: 40 });
    assert.equal(out.tagged, true);
    assert.equal(out.manifestPrefix, '[PRO]');
    const renderOut = await runPluginHook('post_render', { jobId: 'j1', ok: true }, { plugins, timeoutMs: 40 });
    assert.equal(renderOut.ok, true);

    const app = createApp({ dbPath: process.env.CLIPSMITH_DB_PATH, disableWorker: true });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const port = app.address().port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/plugins/reload`, { method: 'POST' });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.loaded, 3);
    } finally {
      await new Promise(r => app.close(r));
    }
  });
});
