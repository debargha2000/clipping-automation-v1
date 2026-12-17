import crypto from 'node:crypto';
import { getConfig } from '../config.js';
import { decryptSecret, encryptSecret } from '../social/vault.js';
import { subscribeDomainEvents } from './events.js';
import { logger } from './logger.js';
import { outboundTraceHeaders } from './trace.js';
import { assertPublicSourceUrl } from './url-guard.js';

export function signWebhookPayload(secret, timestampSec, bodyStr) {
  const mac = crypto.createHmac('sha256', String(secret || ''))
    .update(`${timestampSec}.${bodyStr}`, 'utf8')
    .digest('hex');
  return `t=${timestampSec},v1=${mac}`;
}

export function listWebhooks(db) {
  return db.prepare('SELECT id, name, url, events_json, active, created_at, updated_at FROM webhooks ORDER BY created_at DESC').all()
    .map(r => ({ ...r, active: Boolean(r.active), events: JSON.parse(r.events_json || '["*"]') }));
}

export async function createWebhook(db, { name, url, secret = '', events = ['*'] }) {
  await assertPublicSourceUrl(url, { allowPrivate: getConfig().server.allowPrivateUrls });
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const rawSecret = String(secret || '').trim() || crypto.randomBytes(24).toString('hex');
  const enc = encryptSecret(rawSecret);
  const evList = Array.isArray(events) && events.length > 0 ? events.map(e => String(e).trim()).filter(Boolean) : ['*'];
  db.prepare(`
    INSERT INTO webhooks (id, name, url, secret_enc, events_json, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?)
  `).run(id, String(name || 'Webhook').slice(0, 80), String(url).trim(), enc, JSON.stringify(evList), now, now);
  return { id, name: String(name || 'Webhook').slice(0, 80), url: String(url).trim(), events: evList, secret: rawSecret, active: true, created_at: now };
}

export function deleteWebhook(db, id) {
  return db.prepare('DELETE FROM webhooks WHERE id = ?').run(id).changes > 0;
}

export function listWebhookDeliveries(db, webhookId, limit = 40) {
  return db.prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT ?').all(webhookId, limit);
}

function eventMatches(subscribed, eventType) {
  return subscribed.includes('*') || subscribed.includes(eventType) || subscribed.some(p => p.endsWith(':*') && eventType.startsWith(p.slice(0, -1)));
}

export function listDeadLetterDeliveries(db, limit = 40) {
  return db.prepare(`
    SELECT d.*, w.name AS webhook_name, w.url AS webhook_url
    FROM webhook_deliveries d
    JOIN webhooks w ON w.id = d.webhook_id
    WHERE d.status = 'dead_letter'
    ORDER BY d.created_at DESC
    LIMIT ?
  `).all(limit);
}

export async function retryDeadLetterDelivery(db, deliveryId, { fetchFn = fetch } = {}) {
  const row = db.prepare(`
    SELECT d.*, w.name, w.url, w.secret_enc
    FROM webhook_deliveries d
    JOIN webhooks w ON w.id = d.webhook_id
    WHERE d.id = ?
  `).get(deliveryId);
  if (!row) return null;
  let evt;
  try { evt = JSON.parse(row.payload_json); } catch { evt = { id: row.id, type: row.event_type, timestamp: new Date().toISOString(), payload: {} }; }
  db.prepare("UPDATE webhook_deliveries SET status = 'failed', next_retry_at = NULL WHERE id = ? AND status = 'dead_letter'").run(row.id);
  return deliverWebhookEvent(db, { id: row.webhook_id, name: row.name, url: row.url, secret_enc: row.secret_enc }, evt, {
    fetchFn,
    attemptNum: Number(row.attempt_num || 1) + 1,
  });
}

export async function deliverWebhookEvent(db, webhookRow, evt, { fetchFn = fetch, attemptNum = 1, maxAttempts = null } = {}) {
  const whCfg = getConfig().webhooks || {};
  const effMaxAttempts = maxAttempts ?? (whCfg.retryMax || 5);
  const backoffBaseMs = whCfg.backoffBaseMs || 15_000;
  const deliveryId = crypto.randomUUID();
  const now = new Date().toISOString();
  const bodyStr = JSON.stringify(evt);
  let sig = null;
  try {
    const sec = webhookRow.secret_enc ? decryptSecret(webhookRow.secret_enc) : '';
    if (sec) sig = signWebhookPayload(sec, Math.floor(Date.now() / 1000), bodyStr);
  } catch {}

  let status = 'delivered';
  let httpStatus = null;
  let errorMsg = null;
  let nextRetryAt = null;
  try {
    await assertPublicSourceUrl(webhookRow.url, { allowPrivate: getConfig().server.allowPrivateUrls });
    const res = await fetchFn(webhookRow.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ClipSmith-Event': evt.type,
        'X-ClipSmith-Delivery': deliveryId,
        ...(sig ? { 'X-ClipSmith-Signature': sig } : {}),
        ...outboundTraceHeaders(),
      },
      body: bodyStr,
      signal: AbortSignal.timeout(10_000),
    });
    httpStatus = res.status;
    if (!res.ok) throw new Error(`Webhook HTTP ${res.status}`);
  } catch (err) {
    errorMsg = String(err?.message || 'Webhook delivery failed').slice(0, 300);
    const permanent4xx = httpStatus >= 400 && httpStatus < 500 && ![408, 429].includes(httpStatus);
    if (permanent4xx || attemptNum >= effMaxAttempts) {
      status = 'dead_letter';
    } else {
      status = 'failed';
      const delayMs = Math.min(3_600_000, backoffBaseMs * (2 ** Math.max(0, attemptNum - 1)));
      nextRetryAt = new Date(Date.now() + delayMs).toISOString();
    }
  }

  db.prepare(`
    INSERT INTO webhook_deliveries (id, webhook_id, event_type, payload_json, attempt_num, status, http_status, error, next_retry_at, delivered_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(deliveryId, webhookRow.id, evt.type, bodyStr, attemptNum, status, httpStatus, errorMsg, nextRetryAt, status === 'delivered' ? now : null, now);
  return { id: deliveryId, status, httpStatus, error: errorMsg, nextRetryAt };
}

export async function processDueWebhookRetries(db, { fetchFn = fetch, limit = 20 } = {}) {
  const nowIso = new Date().toISOString();
  const due = db.prepare(`
    SELECT d.*, w.name, w.url, w.secret_enc, w.events_json, w.active
    FROM webhook_deliveries d
    JOIN webhooks w ON w.id = d.webhook_id
    WHERE d.status = 'failed' AND d.next_retry_at IS NOT NULL AND d.next_retry_at <= ? AND w.active = 1
    ORDER BY d.next_retry_at ASC
    LIMIT ?
  `).all(nowIso, limit);
  const results = [];
  for (const row of due) {
    let evt;
    try { evt = JSON.parse(row.payload_json); } catch { evt = { id: row.id, type: row.event_type, timestamp: nowIso, payload: {} }; }
    const nextAttempt = Number(row.attempt_num || 1) + 1;
    // Mark prior failed attempt superseded so the new delivery row tracks the latest retry outcome.
    db.prepare("UPDATE webhook_deliveries SET next_retry_at = NULL WHERE id = ?").run(row.id);
    const webhookRow = { id: row.webhook_id, name: row.name, url: row.url, secret_enc: row.secret_enc };
    results.push(await deliverWebhookEvent(db, webhookRow, evt, { fetchFn, attemptNum: nextAttempt }));
  }
  return results;
}

async function dispatchEventToWebhooks(db, evt, opts = {}) {
  const rows = db.prepare('SELECT * FROM webhooks WHERE active = 1').all();
  const out = [];
  for (const row of rows) {
    const subs = (() => { try { return JSON.parse(row.events_json || '["*"]'); } catch { return ['*']; } })();
    if (!eventMatches(subs, evt.type)) continue;
    out.push(await deliverWebhookEvent(db, row, evt, opts).catch(err => ({ status: 'failed', error: err.message })));
  }
  return out;
}

export function attachWebhookBridge(db, { fetchFn = fetch, retryIntervalMs = 30_000 } = {}) {
  const unsub = subscribeDomainEvents(evt => {
    void dispatchEventToWebhooks(db, evt, { fetchFn }).catch(err => {
      logger.warn('webhooks', 'Webhook dispatch failed', { err });
    });
  });
  const timer = retryIntervalMs > 0
    ? setInterval(() => {
        void processDueWebhookRetries(db, { fetchFn }).catch(err => logger.warn('webhooks', 'Webhook retry sweep failed', { err }));
      }, retryIntervalMs)
    : null;
  timer?.unref?.();
  return () => {
    unsub();
    if (timer) clearInterval(timer);
  };
}
