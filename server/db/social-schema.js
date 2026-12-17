import { ALL_SOCIAL_PLATFORMS_SQL, migrateSocialPlatforms } from './social-migration.js';

export function applySocialSchema(db) {
  migrateSocialPlatforms(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS social_accounts (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL CHECK (platform IN (${ALL_SOCIAL_PLATFORMS_SQL})),
      external_id TEXT NOT NULL,
      parent_external_id TEXT,
      handle TEXT NOT NULL DEFAULT '',
      display_name TEXT NOT NULL DEFAULT '',
      scopes_json TEXT NOT NULL DEFAULT '[]',
      capabilities_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'reauth_required', 'disconnected')),
      last_error TEXT,
      last_used_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(platform, external_id)
    );

    CREATE TABLE IF NOT EXISTS social_credentials (
      account_id TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,
      key_version INTEGER NOT NULL DEFAULT 1,
      access_token_enc TEXT NOT NULL,
      refresh_token_enc TEXT,
      expires_at TEXT,
      refresh_expires_at TEXT,
      scopes_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS social_oauth_states (
      state TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      code_verifier TEXT,
      redirect_uri TEXT NOT NULL,
      frontend_origin TEXT NOT NULL,
      session_hash TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS publish_templates (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL UNIQUE REFERENCES social_accounts(id) ON DELETE CASCADE,
      caption_template TEXT NOT NULL DEFAULT '{hook}\n\n{caption}\n\n{hashtags}\n{attribution}',
      title_template TEXT NOT NULL DEFAULT '{hook}',
      hashtag_set_json TEXT NOT NULL DEFAULT '[]',
      attribution_text TEXT NOT NULL DEFAULT '',
      privacy TEXT NOT NULL DEFAULT 'private',
      share_to_feed INTEGER NOT NULL DEFAULT 1,
      min_spacing_sec INTEGER NOT NULL DEFAULT 7200,
      daily_cap_override INTEGER,
      active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS publish_targets (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
      platform TEXT NOT NULL CHECK (platform IN (${ALL_SOCIAL_PLATFORMS_SQL})),
      idempotency_key TEXT NOT NULL UNIQUE,
      priority_tier INTEGER NOT NULL DEFAULT 2 CHECK (priority_tier IN (1, 2, 3)),
      rendered_title TEXT NOT NULL DEFAULT '',
      rendered_caption TEXT NOT NULL DEFAULT '',
      caption_hash TEXT NOT NULL DEFAULT '',
      options_json TEXT NOT NULL DEFAULT '{}',
      public_object_key TEXT,
      public_media_url TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'scheduled', 'uploading', 'processing_remote', 'verifying', 'published', 'failed', 'dead_letter', 'paused', 'cancelled')
      ),
      scheduled_at TEXT,
      next_retry_at TEXT,
      published_at TEXT,
      remote_id TEXT,
      permalink TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      last_error_code TEXT,
      last_error TEXT,
      locked_until TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(clip_id, account_id)
    );

    CREATE TABLE IF NOT EXISTS publish_attempts (
      id TEXT PRIMARY KEY,
      target_id TEXT NOT NULL REFERENCES publish_targets(id) ON DELETE CASCADE,
      attempt_num INTEGER NOT NULL,
      phase TEXT NOT NULL CHECK (phase IN ('upload_stage', 'init', 'media_upload', 'poll', 'publish', 'verify', 'precheck')),
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL,
      http_status INTEGER,
      quota_units INTEGER NOT NULL DEFAULT 0,
      provider_code TEXT,
      provider_message TEXT,
      outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'transient_error', 'permanent_error', 'rate_limited', 'deduped')),
      container_id TEXT
    );

    CREATE TABLE IF NOT EXISTS publish_metrics (
      id TEXT PRIMARY KEY,
      target_id TEXT NOT NULL REFERENCES publish_targets(id) ON DELETE CASCADE,
      clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      views INTEGER,
      likes INTEGER,
      comments INTEGER,
      shares INTEGER,
      retention_pct REAL,
      ctr_pct REAL,
      viewer_rating INTEGER,
      source TEXT NOT NULL DEFAULT 'manual',
      captured_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS social_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_publish_targets_due ON publish_targets(status, scheduled_at, priority_tier);
    CREATE INDEX IF NOT EXISTS idx_publish_targets_acct_win ON publish_targets(account_id, status, published_at, updated_at);
    CREATE INDEX IF NOT EXISTS idx_publish_targets_job ON publish_targets(job_id, status);
    CREATE INDEX IF NOT EXISTS idx_publish_attempts_target ON publish_attempts(target_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_publish_metrics_acct ON publish_metrics(account_id, captured_at DESC);

    CREATE TRIGGER IF NOT EXISTS trg_publish_targets_immutable_identity
    BEFORE UPDATE ON publish_targets
    FOR EACH ROW
    WHEN NEW.clip_id != OLD.clip_id
      OR NEW.account_id != OLD.account_id
      OR NEW.platform != OLD.platform
      OR NEW.idempotency_key != OLD.idempotency_key
    BEGIN
      SELECT RAISE(ABORT, 'publish_targets identity fields are immutable');
    END;
  `);

  const tgtCols = db.prepare('PRAGMA table_info(publish_targets)').all().map(c => c.name);
  if (!tgtCols.includes('clip_revision_hash')) {
    db.exec('ALTER TABLE publish_targets ADD COLUMN clip_revision_hash TEXT;');
  }
  const stCols = db.prepare('PRAGMA table_info(social_oauth_states)').all().map(c => c.name);
  if (!stCols.includes('session_hash')) {
    db.exec('ALTER TABLE social_oauth_states ADD COLUMN session_hash TEXT;');
  }
}
