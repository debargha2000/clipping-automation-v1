import { applyEnterpriseSchema } from './enterprise-schema.js';
import { applySocialSchema } from './social-schema.js';
import { applyStudioSchema } from './studio-schema.js';

export function applySchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      source_type TEXT NOT NULL DEFAULT 'url',
      stream_url TEXT NOT NULL,
      source_path TEXT,
      source_key TEXT,
      title TEXT NOT NULL,
      preset TEXT NOT NULL DEFAULT 'gaming',
      reframe_mode TEXT NOT NULL DEFAULT 'blur_fit',
      discovery_mode TEXT NOT NULL DEFAULT 'fixed',
      render_policy TEXT NOT NULL DEFAULT 'top_n',
      render_top_n INTEGER NOT NULL DEFAULT 6,
      min_score INTEGER NOT NULL DEFAULT 55,
      hermes_reasoning TEXT NOT NULL DEFAULT 'medium',
      hermes_model TEXT,
      source_quality TEXT NOT NULL DEFAULT '1080',
      subtitle_style TEXT NOT NULL DEFAULT 'karaoke',
      show_hook_banner INTEGER NOT NULL DEFAULT 1,
      auto_delete_source INTEGER NOT NULL DEFAULT 0,
      target_count INTEGER NOT NULL DEFAULT 6,
      status TEXT NOT NULL DEFAULT 'queued',
      current_stage TEXT NOT NULL DEFAULT 'ingest',
      error_message TEXT,
      duration_sec REAL,
      video_width INTEGER,
      video_height INTEGER,
      clips_generated INTEGER NOT NULL DEFAULT 0,
      progress_pct INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pipeline_stages (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      key TEXT NOT NULL,
      label TEXT NOT NULL,
      requires_worker INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued',
      progress INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      started_at TEXT,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS transcript_segments (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      start_sec REAL NOT NULL,
      end_sec REAL NOT NULL,
      text TEXT NOT NULL,
      words_json TEXT NOT NULL DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS clips (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      batch_index INTEGER NOT NULL DEFAULT 1,
      hook TEXT NOT NULL,
      caption TEXT NOT NULL,
      rationale TEXT NOT NULL DEFAULT '',
      excerpt TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      score INTEGER NOT NULL DEFAULT 50,
      base_score INTEGER NOT NULL DEFAULT 50,
      feedback_boost REAL NOT NULL DEFAULT 0,
      duration_sec REAL NOT NULL,
      start_sec REAL NOT NULL,
      end_sec REAL NOT NULL,
      start_label TEXT NOT NULL,
      end_label TEXT NOT NULL,
      thumbnail_concept TEXT NOT NULL DEFAULT '',
      framing_x REAL,
      status TEXT NOT NULL DEFAULT 'pending',
      rejection_reason TEXT,
      render_status TEXT NOT NULL DEFAULT 'queued',
      render_path TEXT,
      render_url TEXT,
      render_check_json TEXT,
      render_checksum TEXT,
      subtitle_path TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS feedback (
      id TEXT PRIMARY KEY,
      clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      decision TEXT NOT NULL DEFAULT 'metrics',
      views INTEGER,
      retention_pct REAL,
      ctr_pct REAL,
      viewer_rating INTEGER,
      notes TEXT,
      tags_snapshot_json TEXT NOT NULL DEFAULT '[]',
      hook_words INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS hermes_memory (
      id TEXT PRIMARY KEY,
      heuristic TEXT NOT NULL,
      tag TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL,
      weight REAL NOT NULL DEFAULT 1.0,
      confidence REAL NOT NULL DEFAULT 0.25,
      sample_size INTEGER NOT NULL DEFAULT 0,
      observed_lift REAL NOT NULL DEFAULT 0,
      last_updated TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS hermes_runs (
      id TEXT PRIMARY KEY,
      job_id TEXT REFERENCES jobs(id) ON DELETE CASCADE,
      mode TEXT NOT NULL,
      model TEXT,
      prompt_summary TEXT,
      raw_response TEXT,
      duration_ms INTEGER,
      error TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS hermes_weight_snapshots (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      trigger TEXT NOT NULL DEFAULT 'auto',
      weights_json TEXT NOT NULL,
      feedback_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhooks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      secret_enc TEXT NOT NULL DEFAULT '',
      events_json TEXT NOT NULL DEFAULT '["*"]',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id TEXT PRIMARY KEY,
      webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      attempt_num INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'delivered' CHECK (status IN ('delivered', 'failed', 'dead_letter')),
      http_status INTEGER,
      error TEXT,
      next_retry_at TEXT,
      delivered_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_stages_job ON pipeline_stages(job_id, position);
    CREATE INDEX IF NOT EXISTS idx_transcript_job ON transcript_segments(job_id, idx);
    CREATE INDEX IF NOT EXISTS idx_clips_job ON clips(job_id, score DESC);
    CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_hermes_runs_job ON hermes_runs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_hermes_snapshots_created ON hermes_weight_snapshots(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_hook ON webhook_deliveries(webhook_id, created_at DESC);
  `);

  const ensureCol = (table, col, def) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    if (!cols.includes(col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def};`);
      return true;
    }
    return false;
  };
  ensureCol('jobs', 'source_key', 'TEXT');
  ensureCol('jobs', 'discovery_mode', "TEXT NOT NULL DEFAULT 'fixed'");
  ensureCol('jobs', 'render_policy', "TEXT NOT NULL DEFAULT 'top_n'");
  ensureCol('jobs', 'render_top_n', 'INTEGER NOT NULL DEFAULT 6');
  ensureCol('jobs', 'min_score', 'INTEGER NOT NULL DEFAULT 55');
  ensureCol('jobs', 'hermes_reasoning', "TEXT NOT NULL DEFAULT 'medium'");
  ensureCol('jobs', 'hermes_model', 'TEXT');
  ensureCol('jobs', 'source_quality', "TEXT NOT NULL DEFAULT '1080'");
  ensureCol('jobs', 'subtitle_style', "TEXT NOT NULL DEFAULT 'karaoke'");
  ensureCol('jobs', 'show_hook_banner', 'INTEGER NOT NULL DEFAULT 1');
  ensureCol('jobs', 'auto_delete_source', 'INTEGER NOT NULL DEFAULT 0');
  ensureCol('jobs', 'whisper_model', 'TEXT');
  ensureCol('jobs', 'whisper_beam_size', 'INTEGER');
  ensureCol('jobs', 'vocabulary_prompt', 'TEXT');
  ensureCol('jobs', 'source_language', 'TEXT');
  ensureCol('feedback', 'source_kind', "TEXT NOT NULL DEFAULT 'editorial'");
  if (ensureCol('jobs', 'progress_pct', 'INTEGER NOT NULL DEFAULT 0')) {
    db.exec(`UPDATE jobs SET progress_pct = 100 WHERE status = 'done';`);
  }
  if (ensureCol('pipeline_stages', 'progress', 'INTEGER NOT NULL DEFAULT 0')) {
    db.exec(`UPDATE pipeline_stages SET progress = 100 WHERE status = 'done';`);
  }
  ensureCol('clips', 'batch_index', 'INTEGER NOT NULL DEFAULT 1');
  ensureCol('clips', 'excerpt', "TEXT NOT NULL DEFAULT ''");
  ensureCol('clips', 'framing_x', 'REAL');
  ensureCol('clips', 'render_check_json', 'TEXT');
  ensureCol('clips', 'render_checksum', 'TEXT');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_jobs_source_key ON jobs(source_key);
    CREATE INDEX IF NOT EXISTS idx_clips_batch ON clips(job_id, batch_index, score DESC);
  `);
  applySocialSchema(db);
  applyStudioSchema(db);
  applyEnterpriseSchema(db);
}
