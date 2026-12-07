import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureDataDirs } from '../paths.js';
import { BASE_HERMES_MEMORY } from './constants.js';

let _db = null;
const _trackedDbs = new Set();

/** Run fn atomically on this connection, rolling back on any throw. */
export function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

export function seedHermesMemoryOn(db) {
  const existing = new Set(db.prepare('SELECT tag FROM hermes_memory').all().map(r => r.tag));
  const now = new Date().toISOString();
  const insert = db.prepare(`
    INSERT INTO hermes_memory (id, heuristic, tag, description, weight, confidence, sample_size, observed_lift, last_updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let inserted = 0;
  for (const row of BASE_HERMES_MEMORY) {
    if (existing.has(row.tag)) continue;
    insert.run(
      crypto.randomUUID(),
      row.heuristic,
      row.tag,
      row.description,
      row.weight,
      row.confidence,
      row.sample_size,
      row.observed_lift,
      now
    );
    inserted++;
  }
  const total = db.prepare('SELECT COUNT(*) AS count FROM hermes_memory').get().count;
  return { inserted, total };
}

function applySchema(db) {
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
      status TEXT NOT NULL DEFAULT 'pending',
      rejection_reason TEXT,
      render_status TEXT NOT NULL DEFAULT 'queued',
      render_path TEXT,
      render_url TEXT,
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

    CREATE INDEX IF NOT EXISTS idx_stages_job ON pipeline_stages(job_id, position);
    CREATE INDEX IF NOT EXISTS idx_transcript_job ON transcript_segments(job_id, idx);
    CREATE INDEX IF NOT EXISTS idx_clips_job ON clips(job_id, score DESC);
    CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_hermes_runs_job ON hermes_runs(created_at DESC);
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
  if (ensureCol('jobs', 'progress_pct', 'INTEGER NOT NULL DEFAULT 0')) {
    db.exec(`UPDATE jobs SET progress_pct = 100 WHERE status = 'done';`);
  }
  if (ensureCol('pipeline_stages', 'progress', 'INTEGER NOT NULL DEFAULT 0')) {
    db.exec(`UPDATE pipeline_stages SET progress = 100 WHERE status = 'done';`);
  }
  ensureCol('clips', 'batch_index', 'INTEGER NOT NULL DEFAULT 1');
  ensureCol('clips', 'excerpt', "TEXT NOT NULL DEFAULT ''");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_jobs_source_key ON jobs(source_key);
    CREATE INDEX IF NOT EXISTS idx_clips_batch ON clips(job_id, batch_index, score DESC);
  `);
}

export function createDatabase(customDbPath = null) {
  let targetPath = customDbPath;
  if (!targetPath) {
    targetPath = ensureDataDirs().dbPath;
  } else if (targetPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }

  const db = new DatabaseSync(targetPath);
  if (targetPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  _trackedDbs.add(db);

  applySchema(db);
  seedHermesMemoryOn(db);
  return db;
}

export function getDb(customDbPath = null) {
  if (customDbPath) {
    return createDatabase(customDbPath);
  }
  if (!_db) {
    _db = createDatabase();
  }
  return _db;
}

export function closeDb() {
  if (_db) {
    try { _db.close(); } catch {}
    _db = null;
  }
  for (const db of _trackedDbs) {
    try { db.close(); } catch {}
  }
  _trackedDbs.clear();
}
