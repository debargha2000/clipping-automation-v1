import { getConfig } from '../../config.js';
import { recordAuditLog } from '../../infra/auth.js';
import {
  beginOidcLogin, beginSamlLogin, completeOidcCallback, getSsoConfig, verifySamlAssertionAndProvision,
} from '../../infra/sso.js';
import { BadRequestError, UnauthorizedError } from '../errors.js';
import { sendJson } from '../io.js';

function originOf(req) {
  const cfg = getConfig();
  return `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host || `127.0.0.1:${cfg.server.port}`}`;
}

export async function handleSsoRoutes({ req, res, pathname, reqUrl, db }) {
  if (pathname === '/api/auth/sso/providers' && req.method === 'GET') {
    const cfg = getSsoConfig();
    sendJson(res, 200, { oidc: cfg.oidc.enabled, saml: cfg.saml.enabled, entityId: cfg.saml.entityId });
    return true;
  }

  if (pathname === '/api/auth/sso/oidc/login' && req.method === 'GET') {
    try {
      const out = beginOidcLogin(originOf(req));
      if (req.headers.accept?.includes('application/json')) sendJson(res, 200, out);
      else res.writeHead(302, { Location: out.authUrl }).end();
    } catch (err) { throw new BadRequestError(err.message); }
    return true;
  }

  if (pathname === '/api/auth/sso/oidc/callback' && req.method === 'GET') {
    const code = reqUrl.searchParams.get('code') || '';
    const state = reqUrl.searchParams.get('state') || '';
    try {
      const out = await completeOidcCallback(db, { code, state });
      recordAuditLog(db, { userId: out.user.id, action: 'sso:oidc_login', resourceType: 'user', resourceId: out.user.id });
      res.setHeader('Set-Cookie', `clipsmith_sid=${encodeURIComponent(out.token)}; HttpOnly; Path=/; SameSite=Lax`);
      sendJson(res, 200, { user: out.user, expiresAt: out.expiresAt });
    } catch (err) { throw new UnauthorizedError(err.message); }
    return true;
  }

  if (pathname === '/api/auth/sso/saml/login' && req.method === 'GET') {
    try {
      const out = beginSamlLogin(originOf(req));
      if (req.headers.accept?.includes('application/json')) sendJson(res, 200, out);
      else res.writeHead(302, { Location: out.authUrl }).end();
    } catch (err) { throw new BadRequestError(err.message); }
    return true;
  }

  if (pathname === '/api/auth/sso/saml/acs' && req.method === 'POST') {
    const bodyText = await new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.once('error', reject);
    });
    let samlB64 = '';
    if (String(req.headers['content-type'] || '').includes('application/json')) {
      try { samlB64 = JSON.parse(bodyText).SAMLResponse || ''; } catch {}
    } else {
      samlB64 = new URLSearchParams(bodyText).get('SAMLResponse') || '';
    }
    try {
      const out = verifySamlAssertionAndProvision(db, samlB64);
      recordAuditLog(db, { userId: out.user.id, action: 'sso:saml_login', resourceType: 'user', resourceId: out.user.id });
      res.setHeader('Set-Cookie', `clipsmith_sid=${encodeURIComponent(out.token)}; HttpOnly; Path=/; SameSite=Lax`);
      sendJson(res, 200, { user: out.user, expiresAt: out.expiresAt });
    } catch (err) { throw new UnauthorizedError(err.message); }
    return true;
  }

  return false;
}

