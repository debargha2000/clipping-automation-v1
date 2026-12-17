import { socialFetchJson } from './http-client.js';

export function buildExtraProviderAuthUrl({ platform, redirectUri, state, codeChallenge, cfg }) {
  if (platform === 'linkedin') {
    const params = new URLSearchParams({
      response_type: 'code', client_id: cfg.linkedin.clientId, redirect_uri: redirectUri,
      state, scope: 'openid profile w_member_social',
    });
    return `https://www.linkedin.com/oauth/v2/authorization?${params.toString()}`;
  }
  if (platform === 'threads') {
    const params = new URLSearchParams({
      client_id: cfg.threads.appId, redirect_uri: redirectUri,
      scope: 'threads_basic,threads_content_publish,threads_manage_insights', response_type: 'code', state,
    });
    return `https://threads.net/oauth/authorize?${params.toString()}`;
  }
  if (platform === 'x') {
    const params = new URLSearchParams({
      response_type: 'code', client_id: cfg.x.clientId, redirect_uri: redirectUri,
      scope: 'tweet.read tweet.write users.read media.write offline.access', state,
      code_challenge: codeChallenge, code_challenge_method: 'S256',
    });
    return `https://twitter.com/i/oauth2/authorize?${params.toString()}`;
  }
  throw new Error('Bluesky uses AT Protocol handle + app-password login (/api/social/accounts/bluesky/connect).');
}

export async function exchangeExtraProviderCode({ platform, code, redirectUri, codeVerifier, cfg }) {
  if (platform === 'linkedin') {
    const tok = await socialFetchJson('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, redirect_uri: redirectUri,
        client_id: cfg.linkedin.clientId, client_secret: cfg.linkedin.clientSecret,
      }),
    });
    const prof = await socialFetchJson(`${cfg.linkedin.apiBase}/v2/userinfo`, { headers: { Authorization: `Bearer ${tok.access_token}` } });
    return [{
      platform: 'linkedin',
      external_id: `urn:li:person:${prof.sub}`,
      handle: prof.name || prof.sub,
      display_name: prof.name || prof.sub,
      scopes: ['w_member_social'],
      capabilities: { privacies: ['CONNECTIONS', 'PUBLIC'] },
      accessToken: tok.access_token,
      expiresAt: tok.expires_in ? new Date(Date.now() + Number(tok.expires_in) * 1000).toISOString() : null,
    }];
  }
  if (platform === 'threads') {
    const tok = await socialFetchJson(`${cfg.threads.apiBase}/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.threads.appId, client_secret: cfg.threads.appSecret,
        grant_type: 'authorization_code', redirect_uri: redirectUri, code,
      }),
    });
    const me = await socialFetchJson(`${cfg.threads.apiBase}/me?fields=id,username,name&access_token=${encodeURIComponent(tok.access_token)}`);
    return [{
      platform: 'threads',
      external_id: String(me.id || tok.user_id),
      handle: me.username ? `@${me.username}` : String(me.id),
      display_name: me.name || me.username || String(me.id),
      scopes: ['threads_basic', 'threads_content_publish'],
      capabilities: { privacies: ['public'] },
      accessToken: tok.access_token,
      expiresAt: tok.expires_in ? new Date(Date.now() + Number(tok.expires_in) * 1000).toISOString() : null,
    }];
  }
  if (platform === 'x') {
    const auth = Buffer.from(`${cfg.x.clientId}:${cfg.x.clientSecret}`).toString('base64');
    const tok = await socialFetchJson(`${cfg.x.apiBase}/2/oauth2/token`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, grant_type: 'authorization_code', redirect_uri: redirectUri, code_verifier: codeVerifier,
      }),
    });
    const me = await socialFetchJson(`${cfg.x.apiBase}/2/users/me`, { headers: { Authorization: `Bearer ${tok.access_token}` } });
    const u = me.data || {};
    return [{
      platform: 'x',
      external_id: u.id,
      handle: u.username ? `@${u.username}` : u.id,
      display_name: u.name || u.username || u.id,
      scopes: String(tok.scope || '').split(/\s+/).filter(Boolean),
      capabilities: { privacies: ['public'] },
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token || null,
      expiresAt: tok.expires_in ? new Date(Date.now() + Number(tok.expires_in) * 1000).toISOString() : null,
    }];
  }
  throw new Error(`Unsupported extra OAuth platform: ${platform}`);
}

export async function authenticateBlueskyAppPassword({ identifier, appPassword, cfg, fetcher = fetch }) {
  const res = await socialFetchJson(`${cfg.bluesky.pdsBase}/xrpc/com.atproto.server.createSession`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: String(identifier || '').trim(), password: String(appPassword || '').trim() }),
    fetcher,
  });
  return {
    platform: 'bluesky',
    external_id: res.did,
    handle: res.handle ? `@${res.handle.replace(/^@/, '')}` : res.did,
    display_name: res.handle || res.did,
    scopes: ['atproto.write'],
    capabilities: { privacies: ['public'] },
    accessToken: res.accessJwt,
    refreshToken: res.refreshJwt || null,
    expiresAt: null,
  };
}
