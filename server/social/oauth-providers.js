import { socialFetchJson } from './http-client.js';

function assertProviderConfigured(platform, cfg) {
  if (platform === 'youtube' && (!cfg.youtube.clientId || !cfg.youtube.clientSecret)) {
    throw new Error('YouTube OAuth not configured (set YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET).');
  }
  if ((platform === 'instagram' || platform === 'facebook') && (!cfg.meta.appId || !cfg.meta.appSecret)) {
    throw new Error('Meta OAuth not configured (set META_APP_ID and META_APP_SECRET).');
  }
  if (platform === 'tiktok' && (!cfg.tiktok.clientKey || !cfg.tiktok.clientSecret)) {
    throw new Error('TikTok OAuth not configured (set TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET).');
  }
}

export function buildProviderAuthUrl({ platform, redirectUri, state, codeChallenge, cfg }) {
  assertProviderConfigured(platform, cfg);
  if (platform === 'youtube') {
    const params = new URLSearchParams({
      client_id: cfg.youtube.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    return `${cfg.youtube.oauthBase}/o/oauth2/v2/auth?${params.toString()}`;
  }
  if (platform === 'facebook' || platform === 'instagram') {
    const scope = platform === 'instagram'
      ? 'instagram_basic,instagram_content_publish,pages_show_list,pages_read_engagement'
      : 'pages_show_list,pages_read_engagement,pages_manage_posts';
    const params = new URLSearchParams({
      client_id: cfg.meta.appId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope,
      state,
    });
    return `https://www.facebook.com/${cfg.meta.graphVersion || 'v26.0'}/dialog/oauth?${params.toString()}`;
  }
  const params = new URLSearchParams({
    client_key: cfg.tiktok.clientKey,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'user.info.basic,video.publish',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  return `${cfg.tiktok.authBase}/v2/auth/authorize/?${params.toString()}`;
}

export async function exchangeProviderAuthCode({ platform, code, redirectUri, codeVerifier, cfg }) {
  assertProviderConfigured(platform, cfg);
  if (platform === 'youtube') {
    const tok = await socialFetchJson(cfg.youtube.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.youtube.clientId,
        client_secret: cfg.youtube.clientSecret,
        code,
        code_verifier: codeVerifier,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      }),
    });
    const expiresAt = tok.expires_in ? new Date(Date.now() + Number(tok.expires_in) * 1000).toISOString() : null;
    const ch = await socialFetchJson(`${cfg.youtube.apiBase}/youtube/v3/channels?part=snippet&mine=true`, {
      headers: { Authorization: `Bearer ${tok.access_token}` },
    });
    const accounts = (ch.items || []).map(item => ({
      platform: 'youtube',
      external_id: item.id,
      handle: item.snippet?.customUrl || `@${(item.snippet?.title || item.id).replace(/\s+/g, '')}`,
      display_name: item.snippet?.title || item.id,
      scopes: String(tok.scope || '').split(/\s+/).filter(Boolean),
      capabilities: { privacies: ['private', 'unlisted', 'public'] },
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token || null,
      expiresAt,
    }));
    if (accounts.length === 0) throw new Error('No YouTube channel found on authorized Google account.');
    return accounts;
  }

  if (platform === 'facebook' || platform === 'instagram') {
    const tokUrl = new URL(`${cfg.meta.graphBase}/oauth/access_token`);
    tokUrl.searchParams.set('client_id', cfg.meta.appId);
    tokUrl.searchParams.set('client_secret', cfg.meta.appSecret);
    tokUrl.searchParams.set('redirect_uri', redirectUri);
    tokUrl.searchParams.set('code', code);
    const shortTok = await socialFetchJson(tokUrl.toString());
    const llUrl = new URL(`${cfg.meta.graphBase}/oauth/access_token`);
    llUrl.searchParams.set('grant_type', 'fb_exchange_token');
    llUrl.searchParams.set('client_id', cfg.meta.appId);
    llUrl.searchParams.set('client_secret', cfg.meta.appSecret);
    llUrl.searchParams.set('fb_exchange_token', shortTok.access_token);
    const longTok = await socialFetchJson(llUrl.toString()).catch(() => shortTok);
    const userToken = longTok.access_token || shortTok.access_token;
    const expiresAt = longTok.expires_in ? new Date(Date.now() + Number(longTok.expires_in) * 1000).toISOString() : null;
    const pages = await socialFetchJson(
      `${cfg.meta.graphBase}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}&access_token=${encodeURIComponent(userToken)}`
    );
    const out = [];
    for (const pg of pages.data || []) {
      const pgTok = pg.access_token || userToken;
      if (platform === 'facebook') {
        out.push({
          platform: 'facebook',
          external_id: pg.id,
          handle: pg.name || pg.id,
          display_name: pg.name || pg.id,
          scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'],
          capabilities: { privacies: ['PUBLISHED', 'UNPUBLISHED'] },
          accessToken: pgTok,
          expiresAt,
        });
      } else if (pg.instagram_business_account?.id) {
        const ig = pg.instagram_business_account;
        out.push({
          platform: 'instagram',
          external_id: ig.id,
          parent_external_id: pg.id,
          handle: ig.username ? `@${ig.username}` : ig.id,
          display_name: ig.name || ig.username || pg.name || ig.id,
          scopes: ['instagram_basic', 'instagram_content_publish', 'pages_show_list', 'pages_read_engagement'],
          capabilities: { privacies: ['public'] },
          accessToken: pgTok,
          expiresAt,
        });
      }
    }
    if (out.length === 0) {
      throw new Error(platform === 'instagram'
        ? 'No Instagram Professional account linked to your Facebook Pages.'
        : 'No manageable Facebook Pages found.');
    }
    return out;
  }

  const tok = await socialFetchJson(`${cfg.tiktok.apiBase}/v2/oauth/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: cfg.tiktok.clientKey,
      client_secret: cfg.tiktok.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }),
  });
  const expiresAt = tok.expires_in ? new Date(Date.now() + Number(tok.expires_in) * 1000).toISOString() : null;
  const refreshExpiresAt = tok.refresh_expires_in ? new Date(Date.now() + Number(tok.refresh_expires_in) * 1000).toISOString() : null;
  const infoRes = await socialFetchJson(`${cfg.tiktok.apiBase}/v2/user/info/?fields=open_id,display_name,username`, {
    headers: { Authorization: `Bearer ${tok.access_token}` },
  });
  const creatorRes = await socialFetchJson(`${cfg.tiktok.apiBase}/v2/post/publish/creator_info/query/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' },
    body: '{}',
  }).catch(() => ({ data: {} }));
  const u = infoRes?.data?.user || {};
  const cData = creatorRes?.data || {};
  return [{
    platform: 'tiktok',
    external_id: u.open_id || tok.open_id,
    handle: u.username ? `@${u.username}` : (tok.open_id || 'tiktok'),
    display_name: u.display_name || u.username || tok.open_id || 'TikTok Creator',
    scopes: String(tok.scope || '').split(',').map(s => s.trim()).filter(Boolean),
    capabilities: {
      privacies: cData.privacy_level_options || ['SELF_ONLY'],
      maxDurationSec: Number(cData.max_video_post_duration_sec || 60),
    },
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token || null,
    expiresAt,
    refreshExpiresAt,
  }];
}

export async function refreshProviderAccessToken(account, refreshToken, cfg) {
  assertProviderConfigured(account.platform, cfg);
  if (account.platform === 'youtube') {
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
  throw new Error(`${account.platform} token expired cleanly; reconnect account via Meta Login.`);
}

export async function revokeProviderToken(account, accessToken, cfg) {
  try {
    if (!accessToken) return;
    if (account.platform === 'youtube') {
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(accessToken)}`, { method: 'POST', signal: AbortSignal.timeout(8000) });
    } else if (account.platform === 'tiktok' && cfg.tiktok.clientKey) {
      await fetch(`${cfg.tiktok.apiBase}/v2/oauth/revoke/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_key: cfg.tiktok.clientKey, client_secret: cfg.tiktok.clientSecret, token: accessToken }),
        signal: AbortSignal.timeout(8000),
      });
    }
  } catch {}
}
