import crypto from 'node:crypto';
import { withTransaction } from '../db/connection.js';
import { listHermesMemory, saveWeightSnapshot } from '../db/repositories.js';
import { scoreBatchCalibrated } from './calibration.js';

export function listBenchmarkRuns(db, limit = 30) {
  return db.prepare('SELECT * FROM benchmark_runs ORDER BY created_at DESC LIMIT ?').all(limit)
    .map(r => ({ ...r, meta: (() => { try { return JSON.parse(r.meta_json || '{}'); } catch { return {}; } })() }));
}

export function recordBenchmarkRun(db, { suite, label, wer = null, cer = null, f1 = null, ece = null, meta = {} }) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO benchmark_runs (id, suite, label, wer, cer, f1, ece, meta_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, String(suite || 'scoring'), String(label || 'run').slice(0, 120), wer, cer, f1, ece, JSON.stringify(meta || {}), now);
  return db.prepare('SELECT * FROM benchmark_runs WHERE id = ?').get(id);
}

export function listScoringExperiments(db, limit = 25) {
  return db.prepare('SELECT * FROM scoring_experiments ORDER BY created_at DESC LIMIT ?').all(limit)
    .map(r => ({ ...r, config: (() => { try { return JSON.parse(r.config_json || '{}'); } catch { return {}; } })() }));
}

export function runAbScoringComparison(db, {
  name = 'Live Calibration A/B',
  jobId = null,
  armALabel = 'baseline',
  armBLabel = 'boosted',
  armAMultiplier = 1.0,
  armBMultiplier = 1.35,
  candidates = [],
} = {}) {
  const memory = listHermesMemory(db);
  const scaleMem = m => memory.map(row => ({ ...row, weight: Math.max(0.2, Math.min(3, 1 + (Number(row.weight) - 1) * m)) }));
  const evalArm = mult => {
    const scored = scoreBatchCalibrated(candidates.length > 0 ? candidates : [
      { hook: 'Opening setup', tags: ['hook', 'climax'], base_score: 76, start_sec: 10, end_sec: 30 },
      { hook: 'Mid punchline', tags: ['funny', 'reaction'], base_score: 82, start_sec: 90, end_sec: 115 },
      { hook: 'Clean payoff', tags: ['payoff', 'insight'], base_score: 79, start_sec: 180, end_sec: 205 },
    ], 240, scaleMem(mult));
    const vals = scored.map(c => Number(c.score || 0));
    const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
    const spread = vals.length > 1 ? Math.max(...vals) - Math.min(...vals) : 0;
    return { avg: Number(avg.toFixed(2)), spread: Number(spread.toFixed(2)) };
  };
  const a = evalArm(armAMultiplier);
  const b = evalArm(armBMultiplier);
  const winner = Math.abs(a.avg + a.spread * 0.25 - (b.avg + b.spread * 0.25)) < 0.25
    ? 'tie'
    : (b.avg + b.spread * 0.25 > a.avg + a.spread * 0.25 ? 'B' : 'A');
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO scoring_experiments (id, name, job_id, arm_a_label, arm_b_label, arm_a_score, arm_b_score, arm_a_spread, arm_b_spread, winner, status, config_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)
  `).run(id, String(name).slice(0, 120), jobId, armALabel, armBLabel, a.avg, b.avg, a.spread, b.spread, winner, JSON.stringify({ armAMultiplier, armBMultiplier }), now);
  return db.prepare('SELECT * FROM scoring_experiments WHERE id = ?').get(id);
}

export function exportAnonymizedWeights(db) {
  const mem = listHermesMemory(db);
  return {
    schema: 'clipsmith-weights-v1',
    exported_at: new Date().toISOString(),
    weights: mem.map(m => ({
      tag: m.tag,
      heuristic: m.heuristic,
      weight: Number(Number(m.weight).toFixed(3)),
      confidence: Number(Number(m.confidence).toFixed(3)),
    })),
  };
}

export function importCommunityWeights(db, payload, label = 'Community Weight Import') {
  const weights = Array.isArray(payload?.weights) ? payload.weights : [];
  if (weights.length === 0) throw new Error('weights array is required');
  return withTransaction(db, () => {
    saveWeightSnapshot(db, { label: `Pre-import backup (${label})`, trigger: 'pre_import' });
    const upd = db.prepare('UPDATE hermes_memory SET weight = ?, confidence = ?, last_updated = ? WHERE tag = ?');
    const now = new Date().toISOString();
    let updated = 0;
    for (const w of weights) {
      const tag = String(w?.tag || '').trim();
      const wt = Number(w?.weight);
      if (!tag || !Number.isFinite(wt)) continue;
      const clampedW = Math.max(0.2, Math.min(2.5, wt));
      const clampedC = Number.isFinite(Number(w?.confidence)) ? Math.max(0.1, Math.min(0.99, Number(w.confidence))) : 0.45;
      updated += upd.run(clampedW, clampedC, now, tag).changes;
    }
    return { updated, totalProvided: weights.length };
  });
}
