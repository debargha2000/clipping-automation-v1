import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';

const SSO_STATES = new Map();

export function getSsoConfig(env = process.env) {
  const samlCertRaw = String(env.CLIPSMITH_SAML_IDP_CERT || '').trim();
  const samlCertPem = samlCertRaw && !samlCertRaw.includes('BEGIN CERTIFICATE') && fs.existsSync(samlCertRaw)
    ? fs.readFileSync(samlCertRaw, 'utf8')
    : samlCertRaw.replace(/\\n/g, '\n');
  return {
    oidc: {
      enabled: Boolean(env.CLIPSMITH_OIDC_CLIENT_ID && (env.CLIPSMITH_OIDC_ISSUER || env.CLIPSMITH_OIDC_AUTHORIZE_URL)),
      issuer: String(env.CLIPSMITH_OIDC_ISSUER || '').trim(),
      clientId: String(env.CLIPSMITH_OIDC_CLIENT_ID || '').trim(),
      clientSecret: String(env.CLIPSMITH_OIDC_CLIENT_SECRET || '').trim(),
      authorizeUrl: String(env.CLIPSMITH_OIDC_AUTHORIZE_URL || '').trim(),
      tokenUrl: String(env.CLIPSMITH_OIDC_TOKEN_URL || '').trim(),
      hsSecret: String(env.CLIPSMITH_OIDC_HS_SECRET || '').trim(),
      jwksJson: env.CLIPSMITH_OIDC_JWKS_JSON ? JSON.parse(env.CLIPSMITH_OIDC_JWKS_JSON) : null,
      scopes: String(env.CLIPSMITH_OIDC_SCOPES || 'openid profile email').trim(),
    },
    saml: {
      enabled: Boolean(env.CLIPSMITH_SAML_SSO_URL && samlCertPem),
      entityId: String(env.CLIPSMITH_SAML_ENTITY_ID || 'urn:clipsmith:sp').trim(),
      ssoUrl: String(env.CLIPSMITH_SAML_SSO_URL || '').trim(),
      idpCertPem: samlCertPem || '',
    },
  };
}

function provisionSsoUserSession(db, { email, name = null, role = 'editor' }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) throw new Error('SSO response missing valid email / NameID');
  let user = db.prepare('SELECT id, email, name, role FROM users WHERE email = ?').get(cleanEmail);
  if (!user) {
    const count = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
    const assignedRole = count === 0 ? 'owner' : (['owner', 'editor', 'viewer'].includes(role) ? role : 'editor');
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const randHash = `sso:${crypto.randomBytes(16).toString('hex')}`;
    db.prepare('INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, cleanEmail, String(name || cleanEmail.split('@')[0]).slice(0, 80), randHash, assignedRole, now);
    user = { id, email: cleanEmail, name: String(name || cleanEmail.split('@')[0]).slice(0, 80), role: assignedRole };
  }
  const token = crypto.randomBytes(24).toString('base64url');
  const hash = crypto.createHash('sha256').update(token, 'utf8').digest('hex');
  const exp = new Date(Date.now() + 7 * 86_400_000).toISOString();
  db.prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), user.id, hash, exp, new Date().toISOString());
  return { token, user, expiresAt: exp };
}

function verifyOidcIdToken(jwt, { expectedIssuer = '', expectedAudience = '', hsSecret = '', jwks = null } = {}) {
  const parts = String(jwt || '').split('.');
  if (parts.length !== 3) throw new Error('Malformed OIDC id_token');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  const sigInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
  const sigBytes = Buffer.from(parts[2], 'base64url');

  let verified = false;
  if (header.alg === 'HS256' && hsSecret) {
    const expected = crypto.createHmac('sha256', hsSecret).update(sigInput).digest();
    verified = sigBytes.length === expected.length && crypto.timingSafeEqual(sigBytes, expected);
  } else if ((header.alg === 'RS256' || header.alg === 'ES256') && Array.isArray(jwks?.keys)) {
    const jwk = jwks.keys.find(k => !header.kid || k.kid === header.kid) || jwks.keys[0];
    if (jwk) {
      const pubKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
      verified = crypto.verify(header.alg === 'RS256' ? 'RSA-SHA256' : 'SHA256', sigInput, pubKey, sigBytes);
    }
  }
  if (!verified) throw new Error('OIDC id_token signature verification failed');
  const nowSec = Math.floor(Date.now() / 1000);
  if (claims.exp && Number(claims.exp) < nowSec - 60) throw new Error('OIDC id_token expired');
  if (expectedIssuer && claims.iss && claims.iss !== expectedIssuer) throw new Error('OIDC issuer mismatch');
  if (expectedAudience && claims.aud && claims.aud !== expectedAudience) throw new Error('OIDC audience mismatch');
  return claims;
}

export function beginOidcLogin(origin, env = process.env) {
  const cfg = getSsoConfig(env).oidc;
  if (!cfg.enabled) throw new Error('OIDC SSO is not configured');
  const state = crypto.randomBytes(18).toString('base64url');
  const codeVerifier = crypto.randomBytes(24).toString('base64url');
  const challenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const redirectUri = `${origin.replace(/\/+$/, '')}/api/auth/sso/oidc/callback`;
  SSO_STATES.set(state, { codeVerifier, redirectUri, exp: Date.now() + 300_000 });
  const authBase = cfg.authorizeUrl || `${cfg.issuer.replace(/\/+$/, '')}/authorize`;
  const u = new URL(authBase);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', cfg.clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('scope', cfg.scopes);
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return { authUrl: u.toString(), state, redirectUri };
}

export async function completeOidcCallback(db, { code, state, env = process.env, fetchFn = fetch }) {
  const saved = SSO_STATES.get(state);
  SSO_STATES.delete(state);
  if (!saved || saved.exp < Date.now()) throw new Error('Invalid or expired OIDC state');
  const cfg = getSsoConfig(env).oidc;
  const tokUrl = cfg.tokenUrl || `${cfg.issuer.replace(/\/+$/, '')}/oauth/token`;
  const tokRes = await fetchFn(tokUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: cfg.clientId,
      ...(cfg.clientSecret ? { client_secret: cfg.clientSecret } : {}),
      code,
      redirect_uri: saved.redirectUri,
      code_verifier: saved.codeVerifier,
    }),
  });
  if (!tokRes.ok) throw new Error(`OIDC token exchange failed (${tokRes.status})`);
  const tok = await tokRes.json();
  const claims = verifyOidcIdToken(tok.id_token, {
    expectedIssuer: cfg.issuer,
    expectedAudience: cfg.clientId,
    hsSecret: cfg.hsSecret,
    jwks: cfg.jwksJson,
  });
  return provisionSsoUserSession(db, { email: claims.email || claims.sub, name: claims.name, role: claims.role || 'editor' });
}

export function beginSamlLogin(origin, env = process.env) {
  const cfg = getSsoConfig(env).saml;
  if (!cfg.enabled) throw new Error('SAML 2.0 SSO is not configured');
  const id = `_${crypto.randomBytes(12).toString('hex')}`;
  const acsUrl = `${origin.replace(/\/+$/, '')}/api/auth/sso/saml/acs`;
  const xml = `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" Version="2.0" IssueInstant="${new Date().toISOString()}" AssertionConsumerServiceURL="${acsUrl}"><saml:Issuer>${cfg.entityId}</saml:Issuer></samlp:AuthnRequest>`;
  const deflated = zlib.deflateRawSync(Buffer.from(xml, 'utf8')).toString('base64');
  const u = new URL(cfg.ssoUrl);
  u.searchParams.set('SAMLRequest', deflated);
  u.searchParams.set('RelayState', origin);
  return { authUrl: u.toString(), requestId: id, acsUrl };
}

export function verifySamlAssertionAndProvision(db, samlResponseB64, { env = process.env } = {}) {
  const cfg = getSsoConfig(env).saml;
  if (!cfg.enabled) throw new Error('SAML 2.0 SSO is not configured');
  const xml = Buffer.from(String(samlResponseB64 || ''), 'base64').toString('utf8');
  const signedInfoMatch = xml.match(/<(?:[\w-]+:)?SignedInfo\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?SignedInfo>/);
  const sigValMatch = xml.match(/<(?:[\w-]+:)?SignatureValue\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?SignatureValue>/);
  if (!signedInfoMatch || !sigValMatch) throw new Error('SAML response missing XML digital signature');
  const sigBytes = Buffer.from(sigValMatch[1].replace(/\s+/g, ''), 'base64');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(signedInfoMatch[0], 'utf8'), cfg.idpCertPem, sigBytes);
  if (!ok) throw new Error('SAML XML Signature verification failed');

  const digMatch = signedInfoMatch[0].match(/<(?:[\w-]+:)?DigestValue\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?DigestValue>/);
  const assertionMatch = xml.match(/<(?:[\w-]+:)?Assertion\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?Assertion>/);
  if (digMatch && assertionMatch) {
    const stripped = assertionMatch[0].replace(/<(?:[\w-]+:)?Signature\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?Signature>/, '');
    const actualDig = crypto.createHash('sha256').update(stripped, 'utf8').digest('base64');
    if (actualDig !== digMatch[1].trim()) throw new Error('SAML Assertion DigestValue mismatch');
  }

  const nameId = xml.match(/<(?:[\w-]+:)?NameID\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?NameID>/)?.[1]?.trim();
  const displayName = xml.match(/Name="name"[\s\S]*?<\/(?:[\w-]+:)?AttributeValue>/i)
    ? xml.match(/Name="name"[\s\S]*?<\/(?:[\w-]+:)?AttributeValue>/i)[0].replace(/<[^>]+>/g, '').trim()
    : null;
  return provisionSsoUserSession(db, { email: nameId, name: displayName, role: 'editor' });
}

