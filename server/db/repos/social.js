import crypto from 'node:crypto';
import { withTransaction } from '../connection.js';

function safeJson(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function serializeSocialAccount(row) {
  if (!row) return null;
  return {
    id: row.id,
    platform: row.platform,
    external_id: row.external_id,
    parent_external_id: row.parent_external_id || null,
    handle: row.handle,
    display_name: row.display_name,
    scopes: safeJson(row.scopes_json, []),
    capabilities: safeJson(row.capabilities_json, {}),
    status: row.status,
    last_error: row.last_error || null,
    last_used_at: row.last_used_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function serializeTemplate(row) {
  if (!row) return null;
  return {
    id: row.id,
    account_id: row.account_id,
    caption_template: row.caption_template,
    title_template: row.title_template,
    hashtag_set: safeJson(row.hashtag_set_json, []),
    attribution_text: row.attribution_text || '',
    privacy: row.privacy,
    share_to_feed: Boolean(row.share_to_feed),
    min_spacing_sec: Number(row.min_spacing_sec || 7200),
    daily_cap_override: row.daily_cap_override != null ? Number(row.daily_cap_override) : null,
    active: Boolean(row.active),
    updated_at: row.updated_at,
  };
}

function defaultPrivacyForPlatform(platform) {
  if (platform === 'youtube') return 'unlisted';
  if (platform === 'tiktok') return 'SELF_ONLY';
  return 'private';
}

export function upsertSocialAccount(db, acct) {
  const now = new Date().toISOString();
  const existing = db.prepare('SELECT id FROM social_accounts WHERE platform = ? AND external_id = ?').get(acct.platform, acct.external_id);
  const id = existing?.id || crypto.randomUUID();
  withTransaction(db, () => {
    if (existing) {
      db.prepare(`
        UPDATE social_accounts
        SET parent_external_id = ?, handle = ?, display_name = ?, scopes_json = ?, capabilities_json = ?, status = 'active', last_error = NULL, updated_at = ?
        WHERE id = ?
      `).run(acct.parent_external_id || null, acct.handle || '', acct.display_name || '', JSON.stringify(acct.scopes || []), JSON.stringify(acct.capabilities || {}), now, id);
    } else {
      db.prepare(`
        INSERT INTO social_accounts (id, platform, external_id, parent_external_id, handle, display_name, scopes_json, capabilities_json, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
      `).run(id, acct.platform, acct.external_id, acct.parent_external_id || null, acct.handle || '', acct.display_name || '', JSON.stringify(acct.scopes || []), JSON.stringify(acct.capabilities || {}), now, now);
      db.prepare(`
        INSERT INTO publish_templates (id, account_id, privacy, updated_at)
        VALUES (?, ?, ?, ?)
      `).run(crypto.randomUUID(), id, defaultPrivacyForPlatform(acct.platform), now);
    }
  });
  return getSocialAccount(db, id);
}

export function getSocialAccount(db, id) {
  return serializeSocialAccount(db.prepare('SELECT * FROM social_accounts WHERE id = ?').get(id));
}

export function listSocialAccounts(db) {
  return db.prepare('SELECT * FROM social_accounts ORDER BY platform ASC, display_name ASC').all().map(row => ({
    ...serializeSocialAccount(row),
    template: getPublishTemplate(db, row.id),
  }));
}

export function updateSocialAccountStatus(db, accountId, { status, last_error = null, last_used_at = undefined }) {
  const fields = ['status = ?', 'last_error = ?', 'updated_at = ?'];
  const vals = [status, last_error, new Date().toISOString()];
  if (last_used_at !== undefined) {
    fields.push('last_used_at = ?');
    vals.push(last_used_at);
  }
  vals.push(accountId);
  db.prepare(`UPDATE social_accounts SET ${fields.join(', ')} WHERE id = ?`).run(...vals);
  return getSocialAccount(db, accountId);
}

export function deleteSocialAccount(db, accountId) {
  return db.prepare('DELETE FROM social_accounts WHERE id = ?').run(accountId).changes > 0;
}

export function saveEncryptedCredentials(db, accountId, cred) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO social_credentials (account_id, key_version, access_token_enc, refresh_token_enc, expires_at, refresh_expires_at, scopes_json, updated_at)
    VALUES (?, 1, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET
      access_token_enc = excluded.access_token_enc,
      refresh_token_enc = COALESCE(excluded.refresh_token_enc, social_credentials.refresh_token_enc),
      expires_at = excluded.expires_at,
      refresh_expires_at = COALESCE(excluded.refresh_expires_at, social_credentials.refresh_expires_at),
      scopes_json = excluded.scopes_json,
      updated_at = excluded.updated_at
  `).run(accountId, cred.access_token_enc, cred.refresh_token_enc || null, cred.expires_at || null, cred.refresh_expires_at || null, JSON.stringify(cred.scopes || []), now);
}

export function getEncryptedCredentials(db, accountId) {
  const row = db.prepare('SELECT * FROM social_credentials WHERE account_id = ?').get(accountId);
  return row ? { ...row, scopes: safeJson(row.scopes_json, []) } : null;
}

export function saveOAuthState(db, item) {
  const now = new Date().toISOString();
  db.prepare("DELETE FROM social_oauth_states WHERE expires_at < ?").run(now);
  db.prepare(`
    INSERT INTO social_oauth_states (state, platform, code_verifier, redirect_uri, frontend_origin, session_hash, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(item.state, item.platform, item.code_verifier || null, item.redirect_uri, item.frontend_origin, item.session_hash || null, now, item.expires_at);
}

export function consumeOAuthState(db, state, platform) {
  const row = db.prepare('SELECT * FROM social_oauth_states WHERE state = ? AND platform = ?').get(state, platform);
  if (!row) return null;
  db.prepare('DELETE FROM social_oauth_states WHERE state = ?').run(state);
  if (Date.parse(row.expires_at) <= Date.now()) return null;
  return row;
}

export function getPublishTemplate(db, accountId) {
  return serializeTemplate(db.prepare('SELECT * FROM publish_templates WHERE account_id = ?').get(accountId));
}

export function upsertPublishTemplate(db, accountId, patch) {
  const cur = getPublishTemplate(db, accountId);
  const now = new Date().toISOString();
  const next = {
    caption_template: patch.caption_template ?? cur?.caption_template ?? '{hook}\n\n{caption}\n\n{hashtags}\n{attribution}',
    title_template: patch.title_template ?? cur?.title_template ?? '{hook}',
    hashtag_set: patch.hashtag_set ?? cur?.hashtag_set ?? [],
    attribution_text: patch.attribution_text ?? cur?.attribution_text ?? '',
    privacy: patch.privacy ?? cur?.privacy ?? 'private',
    share_to_feed: patch.share_to_feed ?? cur?.share_to_feed ?? true,
    min_spacing_sec: patch.min_spacing_sec ?? cur?.min_spacing_sec ?? 7200,
    daily_cap_override: patch.daily_cap_override !== undefined ? patch.daily_cap_override : (cur?.daily_cap_override ?? null),
    active: patch.active ?? cur?.active ?? true,
  };
  db.prepare(`
    INSERT INTO publish_templates (id, account_id, caption_template, title_template, hashtag_set_json, attribution_text, privacy, share_to_feed, min_spacing_sec, daily_cap_override, active, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET
      caption_template = excluded.caption_template,
      title_template = excluded.title_template,
      hashtag_set_json = excluded.hashtag_set_json,
      attribution_text = excluded.attribution_text,
      privacy = excluded.privacy,
      share_to_feed = excluded.share_to_feed,
      min_spacing_sec = excluded.min_spacing_sec,
      daily_cap_override = excluded.daily_cap_override,
      active = excluded.active,
      updated_at = excluded.updated_at
  `).run(cur?.id || crypto.randomUUID(), accountId, next.caption_template, next.title_template, JSON.stringify(next.hashtag_set), next.attribution_text, next.privacy, next.share_to_feed ? 1 : 0, next.min_spacing_sec, next.daily_cap_override, next.active ? 1 : 0, now);
  return getPublishTemplate(db, accountId);
}

export function getSocialSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM social_settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSocialSetting(db, key, value) {
  db.prepare(`
    INSERT INTO social_settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, String(value), new Date().toISOString());
}
