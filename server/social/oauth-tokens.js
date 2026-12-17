import { socialFetchJson } from './http-client.js';

export async function refreshProviderAccessToken(account, refreshToken, cfg) {
  if (account.platform === 'youtube') {
    if (!cfg.youtube.clientId || !cfg.youtube.clientSecret) {
      throw new Error('YouTube OAuth not configured.');
    }
    const tok = await socialFetchJson(cfg.youtube.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.youtube.clientId,
        client_secret: cfg.youtube.clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    return {
      accessToken: tok.access_token,
      expiresAt: tok.expires_in ? new Date(Date.now() + Number(tok.expires_in) * 1000).toISOString() : null,
    };
  }
  if (account.platform === 'tiktok') {
    if (!cfg.tiktok.clientKey || !cfg.tiktok.clientSecret) {
      throw new Error('TikTok OAuth not configured.');
    }
    const tok = await socialFetchJson(`${cfg.tiktok.apiBase}/v2/oauth/token/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: cfg.tiktok.clientKey,
        client_secret: cfg.tiktok.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });
    return {
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token || refreshToken,
      expiresAt: tok.expires_in ? new Date(Date.now() + Number(tok.expires_in) * 1000).toISOString() : null,
      refreshExpiresAt: tok.refresh_expires_in ? new Date(Date.now() + Number(tok.refresh_expires_in) * 1000).toISOString() : null,
    };
  }
  throw new Error(`${account.platform} token expired cleanly; reconnect account.`);
}

export async function revokeProviderToken(account, accessToken, cfg) {
  if (!accessToken) return { revoked: false, error: null };
  try {
    let res = null;
    if (account.platform === 'youtube') {
      const revokeUrl = cfg.youtube.oauthBase ? `${cfg.youtube.oauthBase.replace('accounts.google.com', 'oauth2.googleapis.com')}/revoke` : 'https://oauth2.googleapis.com/revoke';
      res = await fetch(revokeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: accessToken }),
        signal: AbortSignal.timeout(8000),
      });
    } else if (account.platform === 'tiktok' && cfg.tiktok.clientKey) {
      res = await fetch(`${cfg.tiktok.apiBase}/v2/oauth/revoke/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_key: cfg.tiktok.clientKey, client_secret: cfg.tiktok.clientSecret, token: accessToken }),
        signal: AbortSignal.timeout(8000),
      });
    } else if (account.platform === 'facebook' || account.platform === 'instagram') {
      res = await fetch(`${cfg.meta.graphBase}/me/permissions`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(8000),
      });
    } else {
      return { revoked: false, error: null };
    }
    if (!res.ok) return { revoked: false, error: `Provider revoke HTTP ${res.status}` };
    return { revoked: true, error: null };
  } catch (err) {
    return { revoked: false, error: err?.message || 'Provider token revocation failed' };
  }
}
