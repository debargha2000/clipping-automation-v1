import crypto from 'node:crypto';
import { getConfig } from '../config.js';
import { verifyDynamicOAuthToken } from '../mcp/oauth21.js';
import { LOCAL_HOSTS } from './constants.js';
import { sendJson } from './io.js';

function hostNameOf(hostHeader) {
  if (!hostHeader) return '';
  try {
    return new URL(`http://${hostHeader}`).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function sha256Buf(s) {
  return crypto.createHash('sha256').update(String(s || ''), 'utf8').digest();
}

function safeEqual(a, b) {
  if (!a || !b) return false;
  return crypto.timingSafeEqual(sha256Buf(a), sha256Buf(b));
}

export function isAllowedOriginUrl(urlString, cfg = getConfig()) {
  if (!urlString) return false;
  try {
    const u = new URL(String(urlString).trim());
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    const h = u.hostname.toLowerCase();
    const origin = u.origin.toLowerCase();
    const extra = cfg.server.host.toLowerCase();
    if (LOCAL_HOSTS.has(h) || h === extra) return true;
    const socialOrigins = [cfg.social.publicOrigin, cfg.social.apiOrigin]
      .filter(Boolean)
      .map(s => { try { return new URL(s).origin.toLowerCase(); } catch { return ''; } });
    if (socialOrigins.includes(origin)) return true;
    return cfg.server.allowedOrigins.some(entry => entry === origin || entry === h);
  } catch {
    return false;
  }
}

/** Returns Origin when allowed, null when absent, false when present-but-disallowed. */
function allowedRequestOrigin(req, cfg) {
  const origin = req.headers.origin;
  if (!origin) return null;
  return isAllowedOriginUrl(origin, cfg) ? origin : false;
}

function isAllowedHost(req, cfg) {
  const h = hostNameOf(req.headers.host);
  if (!h) return true;
  const extra = cfg.server.host.toLowerCase();
  if (LOCAL_HOSTS.has(h) || h === extra) return true;
  return cfg.server.allowedOrigins.some(entry => {
    try {
      return entry.includes('://') ? new URL(entry).hostname.toLowerCase() === h : entry === h;
    } catch { return entry === h; }
  });
}

function extractPresentedToken(req, pathname, reqUrl) {
  const headerTok = req.headers['x-clipsmith-token'];
  if (typeof headerTok === 'string' && headerTok.trim()) return headerTok.trim();
  const auth = String(req.headers.authorization || '');
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  if ((pathname.startsWith('/media/') || pathname === '/api/events') && reqUrl) {
    const q = reqUrl.searchParams.get('token');
    if (q) return q;
  }
  return '';
}

function requiredScope(req, pathname) {
  if (pathname.startsWith('/mcp')) return 'mcp';
  if (req.method === 'GET' || req.method === 'HEAD') return 'read';
  if (pathname.startsWith('/api/social') || pathname.includes('/publish')) return 'social';
  if (pathname.startsWith('/api/backup') || pathname.startsWith('/api/webhooks') || pathname.startsWith('/api/hermes')) return 'admin';
  return 'write';
}

function authorizeToken(req, pathname, cfg, reqUrl = null, db = null) {
  const tokens = cfg.server.tokens;
  const oauthClientsCount = db ? (() => { try { return db.prepare('SELECT COUNT(*) AS c FROM oauth_clients').get().c; } catch { return 0; } })() : 0;
  if ((!tokens || tokens.length === 0) && (!pathname.startsWith('/mcp') || oauthClientsCount === 0)) {
    return { ok: true, scopes: ['*'] };
  }
  const isMutation = pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const isSensitiveRead = cfg.server.authReadRoutes
    && (pathname.startsWith('/media/') || (pathname.startsWith('/api/') && pathname !== '/api/health' && !/^\/api\/social\/accounts\/[^/]+\/callback$/.test(pathname)));
  if (!isMutation && !isSensitiveRead && !pathname.startsWith('/mcp')) {
    return { ok: true, scopes: ['*'] };
  }
  const presented = extractPresentedToken(req, pathname, reqUrl);
  if (!presented) return { ok: false };
  const needed = requiredScope(req, pathname);
  const match = (tokens || []).find(spec => safeEqual(presented, spec.token));
  if (match) {
    const hasScope = match.scopes.includes('*') || match.scopes.includes('admin') || match.scopes.includes(needed);
    return { ok: hasScope, forbiddenScope: !hasScope, scopes: match.scopes };
  }
  if (db) {
    const dyn = verifyDynamicOAuthToken(db, presented, needed);
    if (dyn.ok || dyn.forbiddenScope) return dyn;
  }
  return { ok: false };
}

/**
 * Enforces host/origin allowlist, rate limits, and constant-time scoped bearer auth
 * for /api, /media, and /mcp routes. Returns true when response was terminated.
 */
export function applySecurityAndCors(req, res, pathname, { rateLimiter = null, reqUrl = null, db = null } = {}) {
  const cfg = getConfig();
  const allowedOrigin = allowedRequestOrigin(req, cfg);
  if (pathname.startsWith('/api/') || pathname.startsWith('/media/') || pathname.startsWith('/mcp')) {
    if (allowedOrigin === false || !isAllowedHost(req, cfg)) {
      sendJson(res, 403, { error: 'Forbidden origin' });
      return true;
    }
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Filename, X-ClipSmith-Token, Mcp-Session-Id');
      res.setHeader('Vary', 'Origin');
    }
    const auth = authorizeToken(req, pathname, cfg, reqUrl, db);
    if (!auth.ok) {
      sendJson(res, auth.forbiddenScope ? 403 : 401, {
        error: auth.forbiddenScope ? 'Token lacks required scope for this route' : 'Missing or invalid ClipSmith API token',
      });
      return true;
    }
    req.authScopes = auth.scopes;
    if (rateLimiter && cfg.server.rateLimitRpm > 0 && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const bucket = pathname === '/api/upload' ? 'upload' : pathname.startsWith('/api/social/accounts/') ? 'oauth' : 'mutating';
      const limit = bucket === 'upload' ? Math.max(10, Math.min(cfg.server.rateLimitRpm, 60)) : cfg.server.rateLimitRpm;
      const check = rateLimiter.check(req, bucket, limit);
      if (!check.allowed) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': String(check.retryAfterSec) });
        res.end(JSON.stringify({ error: `Rate limit exceeded. Retry in ${check.retryAfterSec}s.`, code: 'RATE_LIMITED' }));
        return true;
      }
    }
  }

  if (req.method === 'OPTIONS') {
    const headers = {};
    if (allowedOrigin) {
      headers['Access-Control-Allow-Origin'] = allowedOrigin;
      headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-Filename, X-ClipSmith-Token, Mcp-Session-Id';
      headers['Vary'] = 'Origin';
    }
    res.writeHead(allowedOrigin === false ? 403 : 204, headers);
    res.end();
    return true;
  }

  return false;
}
