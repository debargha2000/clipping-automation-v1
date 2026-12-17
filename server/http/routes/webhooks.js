import { emitDomainEvent, getRecentDomainEvents, subscribeDomainEvents } from '../../infra/events.js';
import { formatPrometheusMetrics } from '../../infra/metrics.js';
import { formatOtlpTraces } from '../../infra/trace.js';
import {
  createWebhook,
  deleteWebhook,
  deliverWebhookEvent,
  listDeadLetterDeliveries,
  listWebhookDeliveries,
  listWebhooks,
  retryDeadLetterDelivery,
} from '../../infra/webhooks.js';
import { listLoadedPlugins, loadPlugins } from '../../plugins/manager.js';
import { getQueueDepth } from '../../pipeline/queue.js';
import { BadRequestError, NotFoundError } from '../errors.js';
import { readJsonBody, sendJson } from '../io.js';

export async function handleObservabilityRoutes({ req, res, pathname, reqUrl, db, coordinator }) {
  if (pathname === '/metrics' && req.method === 'GET') {
    const body = formatPrometheusMetrics({ db, coordinator, queueDepth: getQueueDepth() });
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
    return true;
  }

  if (pathname === '/api/traces' && req.method === 'GET') {
    const limit = Math.min(100, Math.max(1, Number(reqUrl.searchParams.get('limit')) || 40));
    sendJson(res, 200, formatOtlpTraces(limit));
    return true;
  }

  if (pathname === '/api/events' && req.method === 'GET') {
    const accept = String(req.headers.accept || '');
    const mode = reqUrl.searchParams.get('mode') || (accept.includes('application/json') ? 'json' : 'sse');
    const limit = Math.min(60, Math.max(1, Number(reqUrl.searchParams.get('limit')) || 30));
    const recent = getRecentDomainEvents(limit);
    if (mode === 'json') {
      sendJson(res, 200, { events: recent });
      return true;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    for (const evt of recent) {
      res.write(`id: ${evt.id}\nevent: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`);
    }
    const unsubscribe = subscribeDomainEvents(evt => {
      if (res.writableEnded) return;
      res.write(`id: ${evt.id}\nevent: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`);
    });
    const hb = setInterval(() => {
      if (!res.writableEnded) res.write(': keepalive\n\n');
    }, 15_000);
    hb.unref?.();
    const cleanup = () => { clearInterval(hb); unsubscribe(); };
    req.once('close', cleanup);
    res.once('close', cleanup);
    return true;
  }

  if (pathname === '/api/webhooks/dead-letter' && req.method === 'GET') {
    sendJson(res, 200, { deliveries: listDeadLetterDeliveries(db, 40) });
    return true;
  }

  const dlRetryMatch = pathname.match(/^\/api\/webhooks\/deliveries\/([^/]+)\/retry$/);
  if (dlRetryMatch && req.method === 'POST') {
    const out = await retryDeadLetterDelivery(db, dlRetryMatch[1]);
    if (!out) throw new NotFoundError('Webhook delivery not found');
    sendJson(res, 200, out);
    return true;
  }

  if (pathname === '/api/webhooks' && req.method === 'GET') {
    sendJson(res, 200, listWebhooks(db));
    return true;
  }

  if (pathname === '/api/webhooks' && req.method === 'POST') {
    const body = await readJsonBody(req);
    if (!body?.url) throw new BadRequestError('url is required');
    try {
      const created = await createWebhook(db, {
        name: body.name || 'Webhook',
        url: body.url,
        secret: body.secret || '',
        events: body.events,
      });
      sendJson(res, 201, created);
      return true;
    } catch (err) {
      throw new BadRequestError(err.message);
    }
  }

  const webhookTestMatch = pathname.match(/^\/api\/webhooks\/([^/]+)\/test$/);
  if (webhookTestMatch && req.method === 'POST') {
    const row = db.prepare('SELECT * FROM webhooks WHERE id = ?').get(webhookTestMatch[1]);
    if (!row) throw new NotFoundError('Webhook not found');
    const evt = { id: `test_${Date.now()}`, type: 'webhook:test', timestamp: new Date().toISOString(), payload: { webhook_id: row.id } };
    const result = await deliverWebhookEvent(db, row, evt);
    sendJson(res, 200, result);
    return true;
  }

  const webhookDeliveriesMatch = pathname.match(/^\/api\/webhooks\/([^/]+)\/deliveries$/);
  if (webhookDeliveriesMatch && req.method === 'GET') {
    const row = db.prepare('SELECT id FROM webhooks WHERE id = ?').get(webhookDeliveriesMatch[1]);
    if (!row) throw new NotFoundError('Webhook not found');
    sendJson(res, 200, listWebhookDeliveries(db, row.id, 40));
    return true;
  }

  const webhookMatch = pathname.match(/^\/api\/webhooks\/([^/]+)$/);
  if (webhookMatch && req.method === 'DELETE') {
    if (!deleteWebhook(db, webhookMatch[1])) throw new NotFoundError('Webhook not found');
    sendJson(res, 200, { deleted: true, id: webhookMatch[1] });
    return true;
  }

  if (pathname === '/api/plugins' && req.method === 'GET') {
    const plugins = await loadPlugins();
    sendJson(res, 200, { plugins: plugins.map(({ hooks: _h, sourceFile: _s, ...rest }) => rest), loaded: listLoadedPlugins().length });
    return true;
  }

  if (pathname === '/api/plugins/reload' && req.method === 'POST') {
    const plugins = await loadPlugins({ force: true });
    emitDomainEvent('plugins:reloaded', { count: plugins.length });
    sendJson(res, 200, { plugins: plugins.map(({ hooks: _h, sourceFile: _s, ...rest }) => rest), loaded: plugins.length });
    return true;
  }

  return false;
}
