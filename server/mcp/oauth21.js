import crypto from 'node:crypto';
import { getConfig } from '../config.js';
import { BadRequestError, UnauthorizedError } from '../http/errors.js';
import { readJsonBody, sendJson } from '../http/io.js';

function sha256Hex(v) {
  return crypto.createHash('sha256').update(String(v || ''), 'utf8').digest('hex');
}

function sha256Base64Url(v) {
  return crypto.createHash('sha256').update(String(v || ''), 'utf8').digest('base64url');
}

function readFormOrJson(req) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (ct.includes('application/x-www-form-urlencoded')) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.once('end', () => resolve(Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')))));
      req.once('error', reject);
    });
  }
  return readJsonBody(req);
}

function isValidRedirectUri(uri) {
  try {
    const u = new URL(String(uri || '').trim());
    return ['https:', 'http:'].includes(u.protocol);
  } catch { return false; }
}

export function verifyDynamicOAuthToken(db, presentedToken, neededScope = 'mcp') {
  if (!db || !presentedToken) return { ok: false };
  const row = db.prepare(`
    SELECT client_id, scope, expires_at FROM oauth_access_tokens WHERE token_hash = ?
  `).get(sha256Hex(presentedToken));
  if (!row || (row.expires_at && row.expires_at < new Date().toISOString())) return { ok: false };
  const scopes = String(row.scope || '').split(/\s+/).filter(Boolean);
  const ok = scopes.includes('*') || scopes.includes('admin') || scopes.includes(neededScope);
  return { ok, forbiddenScope: !ok, scopes, clientId: row.client_id };
}

export async function handleOAuth21McpRoutes({ req, res, pathname, reqUrl, db }) {
  const cfg = getConfig();
  const origin = `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host || `127.0.0.1:${cfg.server.port}`}`;

  if (pathname === '/.well-known/oauth-protected-resource' && req.method === 'GET') {
    sendJson(res, 200, {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      bearer_methods_supported: ['header'],
      scopes_supported: ['mcp', 'read', 'write', 'social'],
    });
    return true;
  }

  if (pathname === '/.well-known/oauth-authorization-server' && req.method === 'GET') {
    sendJson(res, 200, {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
      scopes_supported: ['mcp', 'read', 'write', 'social'],
    });
    return true;
  }

  if (pathname === '/oauth/register' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter(isValidRedirectUri) : [];
    if (uris.length === 0) throw new BadRequestError('At least one valid redirect_uri is required');
    const clientId = `mcp_${crypto.randomBytes(12).toString('hex')}`;
    const publicClient = body.token_endpoint_auth_method === 'none';
    const clientSecret = publicClient ? null : `sec_${crypto.randomBytes(24).toString('base64url')}`;
    const scope = String(body.scope || 'mcp read write').trim();
    db.prepare(`
      INSERT INTO oauth_clients (client_id, client_secret_hash, client_name, redirect_uris_json, scope, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(clientId, clientSecret ? sha256Hex(clientSecret) : null, String(body.client_name || 'MCP Client').slice(0, 80), JSON.stringify(uris), scope, new Date().toISOString());
    sendJson(res, 201, {
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      client_name: String(body.client_name || 'MCP Client').slice(0, 80),
      redirect_uris: uris,
      scope,
      token_endpoint_auth_method: publicClient ? 'none' : 'client_secret_post',
    });
    return true;
  }

  if (pathname === '/oauth/authorize' && (req.method === 'GET' || req.method === 'POST')) {
    const params = req.method === 'GET' ? Object.fromEntries(reqUrl.searchParams) : await readFormOrJson(req);
    const client = db.prepare('SELECT * FROM oauth_clients WHERE client_id = ?').get(String(params.client_id || ''));
    if (!client) throw new BadRequestError('Unknown client_id');
    const allowedUris = JSON.parse(client.redirect_uris_json || '[]');
    if (!allowedUris.includes(params.redirect_uri)) throw new BadRequestError('Invalid redirect_uri');
    if (params.code_challenge_method !== 'S256' || !params.code_challenge) {
      throw new BadRequestError('OAuth 2.1 requires PKCE code_challenge with code_challenge_method=S256');
    }
    const code = crypto.randomBytes(24).toString('base64url');
    const exp = new Date(Date.now() + 300_000).toISOString();
    db.prepare(`
      INSERT INTO oauth_auth_codes (code, client_id, redirect_uri, scope, code_challenge, code_challenge_method, expires_at)
      VALUES (?, ?, ?, ?, ?, 'S256', ?)
    `).run(code, client.client_id, params.redirect_uri, String(params.scope || client.scope || 'mcp'), params.code_challenge, exp);

    if (req.headers.accept?.includes('application/json')) {
      sendJson(res, 200, { code, state: params.state || null, redirect_uri: params.redirect_uri });
    } else {
      const redir = new URL(params.redirect_uri);
      redir.searchParams.set('code', code);
      if (params.state) redir.searchParams.set('state', params.state);
      res.writeHead(302, { Location: redir.toString() }).end();
    }
    return true;
  }

  if (pathname === '/oauth/token' && req.method === 'POST') {
    const body = await readFormOrJson(req);
    const grantType = String(body.grant_type || '');
    const client = db.prepare('SELECT * FROM oauth_clients WHERE client_id = ?').get(String(body.client_id || ''));
    if (!client) throw new UnauthorizedError('Invalid client_id');
    if (client.client_secret_hash && sha256Hex(body.client_secret || '') !== client.client_secret_hash) {
      throw new UnauthorizedError('Invalid client_secret');
    }

    let scope = client.scope || 'mcp';
    if (grantType === 'authorization_code') {
      const row = db.prepare('SELECT * FROM oauth_auth_codes WHERE code = ? AND client_id = ?').get(String(body.code || ''), client.client_id);
      if (!row || row.used_at || row.expires_at < new Date().toISOString()) throw new UnauthorizedError('Invalid or expired authorization code');
      if (row.redirect_uri !== body.redirect_uri) throw new BadRequestError('redirect_uri mismatch');
      if (!body.code_verifier || sha256Base64Url(body.code_verifier) !== row.code_challenge) {
        throw new UnauthorizedError('PKCE code_verifier mismatch');
      }
      db.prepare('UPDATE oauth_auth_codes SET used_at = ? WHERE code = ?').run(new Date().toISOString(), row.code);
      scope = row.scope;
    } else if (grantType === 'refresh_token') {
      const prev = db.prepare('SELECT * FROM oauth_access_tokens WHERE refresh_token_hash = ? AND client_id = ?')
        .get(sha256Hex(body.refresh_token || ''), client.client_id);
      if (!prev) throw new UnauthorizedError('Invalid refresh_token');
      scope = prev.scope;
      db.prepare('DELETE FROM oauth_access_tokens WHERE id = ?').run(prev.id);
    } else {
      throw new BadRequestError('Unsupported grant_type');
    }

    const accessToken = `csoauth_${crypto.randomBytes(24).toString('base64url')}`;
    const refreshToken = `csref_${crypto.randomBytes(24).toString('base64url')}`;
    const ttlSec = 3600;
    db.prepare(`
      INSERT INTO oauth_access_tokens (id, client_id, token_hash, refresh_token_hash, scope, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), client.client_id, sha256Hex(accessToken), sha256Hex(refreshToken), scope, new Date(Date.now() + ttlSec * 1000).toISOString(), new Date().toISOString());

    sendJson(res, 200, {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ttlSec,
      refresh_token: refreshToken,
      scope,
    });
    return true;
  }

  return false;
}

