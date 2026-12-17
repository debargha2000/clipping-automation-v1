import crypto from 'node:crypto';
import { getConfig } from '../config.js';
import { subscribeDomainEvents } from '../infra/events.js';

export function getPublicVapidKey() {
  return process.env.CLIPSMITH_VAPID_PUBLIC_KEY || 'clipsmith-local-push-vapid-disabled';
}

export function savePushSubscription(db, { endpoint, keys = {}, userAgent = '' }) {
  const ep = String(endpoint || '').trim();
  if (!ep || !/^https?:\/\//i.test(ep)) throw new Error('Valid push endpoint URL is required');
  const existing = db.prepare('SELECT * FROM push_subscriptions WHERE endpoint = ?').get(ep);
  const id = existing?.id || crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, user_agent, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth
  `).run(id, ep, String(keys?.p256dh || ''), String(keys?.auth || ''), String(userAgent || '').slice(0, 180), now);
  return db.prepare('SELECT * FROM push_subscriptions WHERE id = ?').get(id);
}

export async function dispatchPushNotification(db, title, body, { fetchFn = fetch } = {}) {
  const subs = db.prepare('SELECT * FROM push_subscriptions').all();
  if (subs.length === 0) return { sent: 0 };
  const vapidPriv = process.env.CLIPSMITH_VAPID_PRIVATE_KEY || null;
  let sent = 0;
  for (const s of subs) {
    if (!vapidPriv) continue;
    try {
      await fetchFn(s.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', TTL: '60', 'X-ClipSmith-Push': getConfig().social.publicOrigin },
        body: JSON.stringify({ title, body, timestamp: Date.now() }),
        signal: AbortSignal.timeout(5000),
      });
      sent++;
    } catch {}
  }
  return { sent, subscribers: subs.length };
}

export function attachPushEventBridge(db) {
  return subscribeDomainEvents(evt => {
    if (evt.type === 'job:completed') {
      void dispatchPushNotification(db, 'ClipSmith Job Finished', `Generated ${evt.payload.clips_generated} clips.`);
    } else if (evt.type === 'publish:failed') {
      void dispatchPushNotification(db, 'Publish Failed', `${evt.payload.platform}: ${evt.payload.error || 'Error'}`);
    }
  });
}
