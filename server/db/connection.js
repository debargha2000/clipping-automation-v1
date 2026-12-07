import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureDataDirs } from '../paths.js';
import { BASE_HERMES_MEMORY } from './constants.js';
import { applySchema } from './schema.js';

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
