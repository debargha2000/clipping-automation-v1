/**
 * Creates an in-memory per-IP sliding-window rate limiter for HTTP routes.
 * Limits can be customized per bucket (`upload`, `oauth`, `mutating`) or disabled via 0.
 */
export function createRateLimiter({ windowMs = 60_000, maxPerWindow = 240 } = {}) {
  const hits = new Map();

  function pruneOld(now) {
    if (hits.size < 2000) return;
    const cutoff = now - windowMs;
    for (const [key, times] of hits.entries()) {
      const kept = times.filter(t => t > cutoff);
      if (kept.length === 0) hits.delete(key);
      else hits.set(key, kept);
    }
  }

  return {
    check(req, bucket = 'mutating', limitOverride = null) {
      const cap = limitOverride != null ? limitOverride : maxPerWindow;
      if (cap <= 0) return { allowed: true, retryAfterSec: 0 };
      const now = Date.now();
      pruneOld(now);
      const ip = String(req.socket?.remoteAddress || '127.0.0.1');
      const key = `${bucket}:${ip}`;
      const cutoff = now - windowMs;
      const list = (hits.get(key) || []).filter(t => t > cutoff);
      if (list.length >= cap) {
        const retryAfterSec = Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000));
        hits.set(key, list);
        return { allowed: false, retryAfterSec };
      }
      list.push(now);
      hits.set(key, list);
      return { allowed: true, retryAfterSec: 0 };
    },
    clear() {
      hits.clear();
    },
  };
}
