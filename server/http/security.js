import { getConfig } from '../config.js';
import { LOCAL_HOSTS } from './constants.js';
import { sendJson } from './io.js';

export function hostNameOf(hostHeader) {
  if (!hostHeader) return '';
  try {
    return new URL(`http://${hostHeader}`).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Returns Origin when allowed, null when absent, false when present-but-disallowed. */
export function allowedRequestOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return null;
  try {
    const h = new URL(origin).hostname.toLowerCase();
    const extra = getConfig().server.host.toLowerCase();
    if (LOCAL_HOSTS.has(h) || h === extra) return origin;
  } catch {}
  return false;
}

export function isAllowedHost(req) {
  const h = hostNameOf(req.headers.host);
  if (!h) return true;
  const extra = getConfig().server.host.toLowerCase();
  return LOCAL_HOSTS.has(h) || h === extra;
}

export function tokenOk(req) {
  const expected = getConfig().server.token;
  if (!expected) return true;
  return req.headers['x-clipsmith-token'] === expected || req.headers.authorization === `Bearer ${expected}`;
}

/**
 * Enforces local host/origin & bearer token controls for /api and /media routes
 * and handles OPTIONS CORS preflight requests. Returns true if the response was ended.
 */
export function applySecurityAndCors(req, res, pathname) {
  const allowedOrigin = allowedRequestOrigin(req);
  if (pathname.startsWith('/api/') || pathname.startsWith('/media/')) {
    if (allowedOrigin === false || !isAllowedHost(req)) {
      sendJson(res, 403, { error: 'Forbidden origin' });
      return true;
    }
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Filename, X-ClipSmith-Token');
      res.setHeader('Vary', 'Origin');
    }
    if (pathname.startsWith('/api/') && req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS' && !tokenOk(req)) {
      sendJson(res, 401, { error: 'Missing or invalid ClipSmith API token' });
      return true;
    }
  }

  if (req.method === 'OPTIONS') {
    const headers = {};
    if (allowedOrigin) {
      headers['Access-Control-Allow-Origin'] = allowedOrigin;
      headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-Filename, X-ClipSmith-Token';
      headers['Vary'] = 'Origin';
    }
    res.writeHead(allowedOrigin === false ? 403 : 204, headers);
    res.end();
    return true;
  }

  return false;
}
