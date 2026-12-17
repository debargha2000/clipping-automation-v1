import crypto from 'node:crypto';
import { getConfig } from '../../config.js';
import { isAllowedOriginUrl } from '../security.js';
import {
  getEncryptedCredentials,
  getSocialAccount,
  getSocialSetting,
  listSocialAccounts,
  setSocialSetting,
  summarizeFleetYield,
  updateSocialAccountStatus,
  upsertPublishTemplate,
} from '../../db/repositories.js';
import {
  beginPlatformOAuth,
  completePlatformOAuthCallback,
  disconnectSocialAccount,
  getPlatformCredentialStatus,
  SUPPORTED_PLATFORMS,
} from '../../social/oauth.js';
import { computeAccountQuotaSnapshot } from '../../social/scheduler.js';
import { hashNormalizedText, resolveSafePrivacy } from '../../social/templates.js';
import { redactSecretText } from '../../social/vault.js';
import { BadRequestError, NotFoundError } from '../errors.js';
import { readJsonBody, sendJson } from '../io.js';
import { requireUuid } from '../validators.js';

function requestApiOrigin(req, fallback) {
  const host = req.headers.host;
  return host ? `http://${host}` : fallback;
}

function parseOAuthSessionCookie(req) {
  const raw = String(req.headers.cookie || '');
  const m = /(?:^|;\s*)clipsmith_oauth_sid=([^;\s]+)/.exec(raw);
  return m ? crypto.createHash('sha256').update(m[1], 'utf8').digest('hex') : null;
}

export async function handleSocialRoutes({ req, res, reqUrl, pathname, db }) {
  const connectMatch = pathname.match(/^\/api\/social\/accounts\/([^/]+)\/connect$/);
  if (connectMatch && req.method === 'POST') {
    const platform = String(connectMatch[1] || '').toLowerCase();
    if (!SUPPORTED_PLATFORMS.has(platform)) throw new BadRequestError(`Unsupported platform "${platform}".`);
    const body = await readJsonBody(req);
    const fullCfg = getConfig();
    const cfg = fullCfg.social;
    const frontendOrigin = req.headers.origin || body.frontend_origin || cfg.publicOrigin;
    const apiOrigin = body.api_origin || requestApiOrigin(req, cfg.apiOrigin);
    if (!isAllowedOriginUrl(frontendOrigin, fullCfg) || !isAllowedOriginUrl(apiOrigin, fullCfg)) {
      throw new BadRequestError('Disallowed OAuth redirect origin.');
    }
    const sid = crypto.randomBytes(24).toString('base64url');
    const sessionHash = crypto.createHash('sha256').update(sid, 'utf8').digest('hex');
    try {
      const result = beginPlatformOAuth(db, { platform, apiOrigin, frontendOrigin, sessionHash });
      res.setHeader('Set-Cookie', `clipsmith_oauth_sid=${sid}; HttpOnly; SameSite=Lax; Path=/api/social/accounts; Max-Age=600`);
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      throw new BadRequestError(redactSecretText(err?.message || 'OAuth connect failed'));
    }
    return true;
  }

  const cbMatch = pathname.match(/^\/api\/social\/accounts\/([^/]+)\/callback$/);
  if (cbMatch && req.method === 'GET') {
    const platform = String(cbMatch[1] || '').toLowerCase();
    const cfg = getConfig().social;
    const errParam = reqUrl.searchParams.get('error');
    res.setHeader('Set-Cookie', 'clipsmith_oauth_sid=; HttpOnly; SameSite=Lax; Path=/api/social/accounts; Max-Age=0');
    if (errParam) {
      const dest = `${cfg.publicOrigin}/social?oauth_error=${encodeURIComponent(redactSecretText(errParam))}`;
      res.writeHead(302, { Location: dest });
      res.end();
      return true;
    }
    const code = reqUrl.searchParams.get('code');
    const state = reqUrl.searchParams.get('state');
    const sessionHash = parseOAuthSessionCookie(req);
    try {
      const result = await completePlatformOAuthCallback(db, { platform, code, state, sessionHash });
      const dest = `${result.frontendOrigin}/social?connected=${encodeURIComponent(platform)}&count=${result.accounts.length}`;
      res.writeHead(302, { Location: dest });
      res.end();
    } catch (err) {
      const msg = redactSecretText(err?.message || 'OAuth callback failed');
      const dest = `${cfg.publicOrigin}/social?oauth_error=${encodeURIComponent(msg)}`;
      res.writeHead(302, { Location: dest });
      res.end();
    }
    return true;
  }

  if (pathname === '/api/social/accounts' && req.method === 'GET') {
    const cfg = getConfig().social;
    const apiOrigin = requestApiOrigin(req, cfg.apiOrigin).replace(/\/+$/, '');
    const accounts = listSocialAccounts(db).map(a => ({
      ...a,
      quota: computeAccountQuotaSnapshot(db, a),
    }));
    sendJson(res, 200, {
      accounts,
      platforms: getPlatformCredentialStatus(cfg),
      privacyLock: cfg.privacyLock,
      socialEnabled: cfg.enabled,
      globalPaused: getSocialSetting(db, 'global_paused', '0') === '1',
      callbackUrls: {
        youtube: `${apiOrigin}/api/social/accounts/youtube/callback`,
        instagram: `${apiOrigin}/api/social/accounts/instagram/callback`,
        facebook: `${apiOrigin}/api/social/accounts/facebook/callback`,
        tiktok: `${apiOrigin}/api/social/accounts/tiktok/callback`,
      },
    });
    return true;
  }

  const tplMatch = pathname.match(/^\/api\/social\/accounts\/([^/]+)\/template$/);
  if (tplMatch && req.method === 'PUT') {
    const id = requireUuid(tplMatch[1], 'Invalid account id');
    const account = getSocialAccount(db, id);
    if (!account) throw new NotFoundError('Social account not found');
    const body = await readJsonBody(req);
    const privacy = resolveSafePrivacy({
      platform: account.platform,
      requestedPrivacy: body.privacy,
      capabilities: account.capabilities,
      privacyLock: getConfig().social.privacyLock,
      allowPublic: body.allow_public === true,
    });
    const minSpacing = Math.max(60, Math.min(86_400, Number(body.min_spacing_sec ?? 7200) || 7200));
    const capOverride = body.daily_cap_override != null && body.daily_cap_override !== ''
      ? Math.max(1, Math.min(400, Math.trunc(Number(body.daily_cap_override))))
      : null;
    const hashtagSet = Array.isArray(body.hashtag_set)
      ? body.hashtag_set.map(s => String(s || '').trim()).filter(Boolean).slice(0, 20)
      : undefined;
    const template = upsertPublishTemplate(db, id, {
      caption_template: typeof body.caption_template === 'string' ? body.caption_template.slice(0, 2000) : undefined,
      title_template: typeof body.title_template === 'string' ? body.title_template.slice(0, 200) : undefined,
      hashtag_set: hashtagSet,
      attribution_text: typeof body.attribution_text === 'string' ? body.attribution_text.slice(0, 400) : undefined,
      privacy,
      share_to_feed: body.share_to_feed,
      min_spacing_sec: minSpacing,
      daily_cap_override: capOverride,
      active: body.active,
    });
    sendJson(res, 200, { ok: true, template, captionHash: hashNormalizedText(template.caption_template) });
    return true;
  }

  const pauseAcctMatch = pathname.match(/^\/api\/social\/accounts\/([^/]+)\/pause$/);
  if (pauseAcctMatch && req.method === 'POST') {
    const id = requireUuid(pauseAcctMatch[1], 'Invalid account id');
    const account = getSocialAccount(db, id);
    if (!account) throw new NotFoundError('Social account not found');
    const body = await readJsonBody(req);
    const updated = updateSocialAccountStatus(db, id, {
      status: body.paused ? 'paused' : 'active',
      last_error: body.paused ? 'Paused by operator' : null,
    });
    sendJson(res, 200, { ok: true, account: updated });
    return true;
  }

  const delAcctMatch = pathname.match(/^\/api\/social\/accounts\/([^/]+)$/);
  if (delAcctMatch && req.method === 'DELETE') {
    const id = requireUuid(delAcctMatch[1], 'Invalid account id');
    const result = await disconnectSocialAccount(db, id);
    if (!result?.deleted) throw new NotFoundError('Social account not found');
    sendJson(res, 200, { ok: true, revoked: result.revoked, revokeError: result.revokeError || null });
    return true;
  }

  if (pathname === '/api/social/pause' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const paused = body.paused !== false;
    setSocialSetting(db, 'global_paused', paused ? '1' : '0');
    sendJson(res, 200, { ok: true, globalPaused: paused });
    return true;
  }

  if (pathname === '/api/social/health' && req.method === 'GET') {
    const cfg = getConfig().social;
    const accounts = listSocialAccounts(db);
    const quotas = accounts.map(a => computeAccountQuotaSnapshot(db, a));
    const expiringTokens = accounts
      .map(a => {
        const c = getEncryptedCredentials(db, a.id);
        const exp = c?.refresh_expires_at || c?.expires_at || null;
        if (!exp) return null;
        const daysLeft = Number(((Date.parse(exp) - Date.now()) / 86_400_000).toFixed(1));
        return daysLeft <= 7 ? { accountId: a.id, platform: a.platform, handle: a.handle, expiresAt: exp, daysLeft } : null;
      })
      .filter(Boolean);
    sendJson(res, 200, {
      ok: true,
      enabled: cfg.enabled,
      globalPaused: getSocialSetting(db, 'global_paused', '0') === '1',
      privacyLock: cfg.privacyLock,
      platforms: getPlatformCredentialStatus(cfg),
      quotas,
      expiringTokens,
      yieldSummary: summarizeFleetYield(db, 30),
    });
    return true;
  }

  return false;
}
