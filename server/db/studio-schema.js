import { applyGrowthSchema } from './growth-schema.js';

export function applyStudioSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS brand_kits (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      logo_path TEXT,
      font_path TEXT,
      font_name TEXT NOT NULL DEFAULT 'Arial',
      intro_path TEXT,
      outro_path TEXT,
      primary_color TEXT NOT NULL DEFAULT '&H003DFFC6',
      secondary_color TEXT NOT NULL DEFAULT '&H00FFFFFF',
      watermark_position TEXT NOT NULL DEFAULT 'tr',
      watermark_opacity REAL NOT NULL DEFAULT 0.85,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS broll_assets (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      source_provider TEXT NOT NULL DEFAULT 'local',
      remote_url TEXT,
      local_path TEXT NOT NULL,
      duration_sec REAL NOT NULL DEFAULT 0,
      width INTEGER NOT NULL DEFAULT 1080,
      height INTEGER NOT NULL DEFAULT 1920,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS clip_overlays (
      id TEXT PRIMARY KEY,
      clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL REFERENCES broll_assets(id) ON DELETE CASCADE,
      start_sec REAL NOT NULL,
      end_sec REAL NOT NULL,
      mode TEXT NOT NULL DEFAULT 'cutaway' CHECK (mode IN ('cutaway', 'pip')),
      opacity REAL NOT NULL DEFAULT 1.0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS voiceover_tracks (
      id TEXT PRIMARY KEY,
      clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
      engine TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'en',
      voice TEXT NOT NULL DEFAULT 'default',
      script_text TEXT NOT NULL,
      audio_path TEXT NOT NULL,
      duration_sec REAL NOT NULL DEFAULT 0,
      duck_db REAL NOT NULL DEFAULT -14,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_clip_overlays_clip ON clip_overlays(clip_id, start_sec);
    CREATE INDEX IF NOT EXISTS idx_voiceover_clip ON voiceover_tracks(clip_id);
  `);

  const ensureCol = (table, col, def) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def};`);
  };
  ensureCol('transcript_segments', 'speaker', 'TEXT');
  ensureCol('clips', 'subtitle_style', 'TEXT');
  ensureCol('clips', 'episode_index', 'INTEGER');
  ensureCol('jobs', 'brand_kit_id', 'TEXT');
  ensureCol('jobs', 'voiceover_json', 'TEXT');
  ensureCol('broll_assets', 'embedding_json', 'TEXT');
  ensureCol('voiceover_tracks', 'lipsync_path', 'TEXT');
  applyGrowthSchema(db);
}
