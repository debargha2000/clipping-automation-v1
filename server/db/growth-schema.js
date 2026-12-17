export function applyGrowthSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS watched_channels (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      channel_name TEXT,
      channel_url TEXT,
      feed_url TEXT,
      job_template_json TEXT NOT NULL DEFAULT '{}',
      backlog_mode TEXT NOT NULL DEFAULT 'latest',
      active INTEGER NOT NULL DEFAULT 1,
      last_polled_at TEXT,
      last_video_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_watched_platform_channel ON watched_channels(platform, channel_id);

    CREATE TABLE IF NOT EXISTS creator_profiles (
      id TEXT PRIMARY KEY,
      creator_key TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL DEFAULT '',
      topics_json TEXT NOT NULL DEFAULT '[]',
      catchphrases_json TEXT NOT NULL DEFAULT '[]',
      collaborators_json TEXT NOT NULL DEFAULT '[]',
      series_json TEXT NOT NULL DEFAULT '[]',
      running_jokes_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      workspace_id TEXT,
      name TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL DEFAULT 'editor',
      last_used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_creator_profiles_key ON creator_profiles(creator_key);
    CREATE INDEX IF NOT EXISTS idx_api_keys_ws ON api_keys(workspace_id, created_at DESC);
  `);

  const ensureCol = (table, col, def) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def};`);
  };
  ensureCol('jobs', 'creator_key', 'TEXT');
  ensureCol('jobs', 'sport_type', 'TEXT');
  ensureCol('jobs', 'rerank_enabled', 'INTEGER NOT NULL DEFAULT 0');
}
