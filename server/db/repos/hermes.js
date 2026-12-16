import crypto from 'node:crypto';
import { serializeFeedback } from '../serializers.js';

export function insertFeedbackRow(db, fb) {
  db.prepare(`
    INSERT INTO feedback (
      id, clip_id, job_id, decision, source_kind, views, retention_pct, ctr_pct,
      viewer_rating, notes, tags_snapshot_json, hook_words, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    fb.id,
    fb.clip_id,
    fb.job_id,
    fb.decision,
    fb.source_kind || (['approved', 'rejected'].includes(fb.decision) ? 'editorial' : 'platform_metrics'),
    fb.views ?? null,
    fb.retention_pct ?? null,
    fb.ctr_pct ?? null,
    fb.viewer_rating ?? null,
    fb.notes ?? null,
    JSON.stringify(fb.tags_snapshot || []),
    fb.hook_words ?? 0,
    fb.created_at
  );
}

export function recordHermesRun(db, { jobId, mode, model, promptSummary, rawResponse, durationMs, error }) {
  db.prepare(`
    INSERT INTO hermes_runs (id, job_id, mode, model, prompt_summary, raw_response, duration_ms, error, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    jobId,
    mode,
    model,
    promptSummary,
    rawResponse,
    durationMs,
    error,
    new Date().toISOString()
  );
}

export function listHermesMemory(db) {
  return db.prepare('SELECT * FROM hermes_memory ORDER BY weight DESC').all();
}

export function saveWeightSnapshot(db, { label, trigger = 'auto', retain = 50 } = {}) {
  const id = crypto.randomUUID();
  const weights = listHermesMemory(db).map(r => ({
    id: r.id, heuristic: r.heuristic, tag: r.tag, description: r.description,
    weight: r.weight, confidence: r.confidence, sample_size: r.sample_size, observed_lift: r.observed_lift,
  }));
  const feedbackCount = db.prepare('SELECT COUNT(*) AS c FROM feedback').get().c;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO hermes_weight_snapshots (id, label, trigger, weights_json, feedback_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, String(label || 'Weight snapshot').slice(0, 120), trigger, JSON.stringify(weights), feedbackCount, now);
  if (retain > 0) {
    db.prepare(`
      DELETE FROM hermes_weight_snapshots
      WHERE id NOT IN (SELECT id FROM hermes_weight_snapshots ORDER BY created_at DESC LIMIT ?)
    `).run(retain);
  }
  return { id, label, trigger, feedback_count: feedbackCount, created_at: now };
}

export function listWeightSnapshots(db, limit = 20) {
  return db.prepare(
    'SELECT id, label, trigger, feedback_count, created_at FROM hermes_weight_snapshots ORDER BY created_at DESC LIMIT ?'
  ).all(limit);
}

export function getWeightSnapshot(db, id) {
  const row = db.prepare('SELECT * FROM hermes_weight_snapshots WHERE id = ?').get(id);
  if (!row) return null;
  let weights = [];
  try { weights = JSON.parse(row.weights_json || '[]'); } catch {}
  return { ...row, weights };
}

export function listFeedbackEntries(db, limit = 200) {
  return db.prepare('SELECT * FROM feedback ORDER BY created_at DESC LIMIT ?').all(limit).map(serializeFeedback);
}

export function getHealthCounts(db) {
  return {
    jobs: db.prepare('SELECT COUNT(*) AS c FROM jobs').get().c,
    clips: db.prepare('SELECT COUNT(*) AS c FROM clips').get().c,
    feedback: db.prepare('SELECT COUNT(*) AS c FROM feedback').get().c,
  };
}

export function getHermesOverview(db) {
  const memory = listHermesMemory(db);
  const jobs = db.prepare('SELECT id, status, clips_generated FROM jobs').all();
  const feedback = db.prepare('SELECT id, views, retention_pct, ctr_pct, viewer_rating, decision FROM feedback').all();
  const clips = db.prepare('SELECT id, status, score, render_status FROM clips').all();
  const runs = db.prepare(
    'SELECT id, job_id, mode, model, prompt_summary, duration_ms, error, created_at FROM hermes_runs ORDER BY created_at DESC LIMIT 20'
  ).all();

  const retVals = feedback.filter(f => f.retention_pct != null);
  const viewVals = feedback.filter(f => f.views != null);

  return {
    memory,
    runs,
    snapshots: listWeightSnapshots(db, 15),
    metrics: {
      totalJobs: jobs.length,
      totalClips: clips.length,
      renderedClips: clips.filter(c => c.render_status === 'rendered').length,
      totalFeedback: feedback.length,
      avgRetention: retVals.length
        ? (retVals.reduce((s, f) => s + Number(f.retention_pct), 0) / retVals.length).toFixed(1)
        : null,
      avgViews: viewVals.length
        ? Math.round(viewVals.reduce((s, f) => s + Number(f.views), 0) / viewVals.length)
        : null,
      approvedClips: clips.filter(c => c.status === 'approved').length,
      rejectedClips: clips.filter(c => c.status === 'rejected').length,
    },
  };
}
