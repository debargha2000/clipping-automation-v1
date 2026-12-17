export const ALL_SOCIAL_PLATFORMS_SQL = "'youtube', 'instagram', 'facebook', 'tiktok', 'linkedin', 'threads', 'bluesky', 'x'";

export function migrateSocialPlatforms(db) {
  const sa = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='social_accounts'").get()?.sql || '';
  if (sa && !sa.includes("'linkedin'")) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN IMMEDIATE;
      CREATE TABLE social_accounts_v2 (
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
      INSERT INTO social_accounts_v2 SELECT * FROM social_accounts;
      DROP TABLE social_accounts;
      ALTER TABLE social_accounts_v2 RENAME TO social_accounts;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  }

  const pt = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='publish_targets'").get()?.sql || '';
  if (pt && !pt.includes("'linkedin'")) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN IMMEDIATE;
      DROP TRIGGER IF EXISTS trg_publish_targets_immutable_identity;
      CREATE TABLE publish_targets_v2 (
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
        clip_revision_hash TEXT,
        UNIQUE(clip_id, account_id)
      );
      INSERT INTO publish_targets_v2 SELECT id, job_id, clip_id, account_id, platform, idempotency_key, priority_tier,
        rendered_title, rendered_caption, caption_hash, options_json, public_object_key, public_media_url, status,
        scheduled_at, next_retry_at, published_at, remote_id, permalink, attempts, max_attempts, last_error_code,
        last_error, locked_until, created_at, updated_at, clip_revision_hash FROM publish_targets;
      DROP TABLE publish_targets;
      ALTER TABLE publish_targets_v2 RENAME TO publish_targets;
      CREATE INDEX IF NOT EXISTS idx_publish_targets_due ON publish_targets(status, scheduled_at, priority_tier);
      CREATE INDEX IF NOT EXISTS idx_publish_targets_acct_win ON publish_targets(account_id, status, published_at, updated_at);
      CREATE INDEX IF NOT EXISTS idx_publish_targets_job ON publish_targets(job_id, status);
      CREATE TRIGGER IF NOT EXISTS trg_publish_targets_immutable_identity
      BEFORE UPDATE ON publish_targets
      FOR EACH ROW
      WHEN NEW.clip_id != OLD.clip_id OR NEW.account_id != OLD.account_id OR NEW.platform != OLD.platform OR NEW.idempotency_key != OLD.idempotency_key
      BEGIN SELECT RAISE(ABORT, 'publish_targets identity fields are immutable'); END;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  }
}
