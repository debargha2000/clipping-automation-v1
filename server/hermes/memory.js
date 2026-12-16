import crypto from 'node:crypto';
import { withTransaction } from '../db/connection.js';
import { getWeightSnapshot, insertFeedbackRow, listHermesMemory, saveWeightSnapshot } from '../db/repositories.js';
import {
  ALLOWED_TAGS,
  HOOK_MAX_CHARS,
  HOOK_MAX_WORDS,
  buildHookFromText,
  countHookWords,
  inferTagsFromText,
  normalizeHookText,
} from './hooks.js';

export {
  ALLOWED_TAGS,
  HOOK_MAX_CHARS,
  HOOK_MAX_WORDS,
  buildHookFromText,
  countHookWords,
  inferTagsFromText,
  normalizeHookText,
};

export function weightForTag(memory, tag) {
  const row = memory.find(m => m.tag === tag);
  return row ? Number(row.weight) || 1.0 : 1.0;
}

export function scoreClipWithMemory({ baseScore = 55, tags = [], hook = '', memory = [] }) {
  const hookWords = countHookWords(hook);
  let boost = 0;
  for (const t of tags) {
    const w = weightForTag(memory, t);
    boost += (w - 1.0) * 28;
  }
  const hookKey = hookWords <= 6 ? 'hook_short' : 'hook_long';
  boost += (weightForTag(memory, hookKey) - 1.0) * 18;
  if (hookWords > 0 && hookWords <= 6) boost += 3;
  else if (hookWords > 10) boost -= 3;

  const rawFinal = Number(baseScore) + boost;
  // Compress high scores above 84 asymptotically so learned positive boosts preserve top-end ranking granularity.
  const shapedFinal = rawFinal <= 84 ? rawFinal : 84 + (rawFinal - 84) * 0.45;
  const finalScore = Math.max(1, Math.min(99, Math.round(shapedFinal)));
  return {
    score: finalScore,
    base_score: Math.max(1, Math.min(99, Math.round(Number(baseScore)))),
    feedback_boost: Number(boost.toFixed(2)),
  };
}

export function computeMetricBaseline(db, { accountId = null, platform = null } = {}) {
  const pickMedian = rows => {
    const vals = rows.map(r => Number(r.views)).filter(v => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
    if (vals.length < 3) return null;
    const mid = Math.floor(vals.length / 2);
    return vals.length % 2 === 1 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
  };
  try {
    if (accountId) {
      const acctMed = pickMedian(db.prepare('SELECT views FROM publish_metrics WHERE account_id = ? AND views IS NOT NULL').all(accountId));
      if (acctMed != null) return Math.max(100, acctMed);
    }
    if (platform) {
      const platMed = pickMedian(db.prepare('SELECT views FROM publish_metrics WHERE platform = ? AND views IS NOT NULL').all(platform));
      if (platMed != null) return Math.max(100, platMed);
    }
  } catch {}
  return 2000;
}

export function computeFeedbackUpdates({ memory, clip, feedback, outcomeScale = 1.0, baselineViews = 2000 }) {
  let outcome = 0;
  let signals = 0;
  const isEditorial = feedback.decision === 'approved' || feedback.decision === 'rejected';

  if (feedback.decision === 'approved') {
    outcome += 0.45;
    signals += 1;
  } else if (feedback.decision === 'rejected') {
    outcome += -0.55;
    signals += 1;
  }

  if (feedback.retention_pct != null && Number.isFinite(Number(feedback.retention_pct))) {
    outcome += (Number(feedback.retention_pct) - 45) / 40;
    signals += 1;
  }
  if (feedback.views != null && Number.isFinite(Number(feedback.views))) {
    const denom = Math.max(100, Number(baselineViews) || 2000);
    outcome += Math.max(-1, Math.min(1, Math.log((Number(feedback.views) + 1) / denom) / Math.log(10)));
    signals += 1;
  }
  if (feedback.viewer_rating != null && Number.isFinite(Number(feedback.viewer_rating))) {
    outcome += (Number(feedback.viewer_rating) - 3) / 2;
    signals += 1;
  }
  if (feedback.ctr_pct != null && Number.isFinite(Number(feedback.ctr_pct))) {
    outcome += (Number(feedback.ctr_pct) - 5) / 10;
    signals += 1;
  }

  if (signals === 0) return [];
  const scale = Number.isFinite(Number(outcomeScale)) ? Number(outcomeScale) : 1.0;
  outcome = Math.max(-1.8, Math.min(1.8, (outcome / signals) * scale));

  const tags = [...new Set((Array.isArray(clip.tags) ? clip.tags : []).map(t => String(t).trim()).filter(Boolean))];
  const updates = [];

  const stepBase = isEditorial ? 0.35 : 0.22;
  const touch = (tag, heuristic, description) => {
    const row = memory.find(m => m.tag === tag);
    const prevWeight = row ? Number(row.weight) : 1.0;
    const prevN = row ? Number(row.sample_size) : 0;
    const n = prevN + 1;
    const step = stepBase / Math.sqrt(n);
    const newWeight = Math.max(0.3, Math.min(2.2, prevWeight + step * outcome));
    const confidence = Math.min(0.99, 1 - 1 / (1 + n * 0.6));
    const observed_lift = Number(((newWeight - 1.0) * 100).toFixed(1));
    updates.push({
      id: row ? row.id : null,
      tag,
      heuristic,
      weight: Number(newWeight.toFixed(4)),
      confidence: Number(confidence.toFixed(4)),
      sample_size: n,
      observed_lift,
      description: row?.description || description,
    });
  };

  for (const t of tags) {
    touch(t, `tag:${t}`, t.replace(/_/g, ' '));
  }

  const hookWords = countHookWords(clip.hook);
  if (hookWords <= 6) {
    touch('hook_short', 'hook:short', 'Hook <= 6 words');
  } else {
    touch('hook_long', 'hook:long', 'Hook > 6 words');
  }

  return updates;
}

export function applyMemoryUpdatesToDb(db, updates) {
  const now = new Date().toISOString();
  const updStmt = db.prepare(`
    UPDATE hermes_memory
    SET weight = ?, confidence = ?, sample_size = ?, observed_lift = ?, last_updated = ?
    WHERE id = ?
  `);
  const insStmt = db.prepare(`
    INSERT INTO hermes_memory (id, heuristic, tag, description, weight, confidence, sample_size, observed_lift, last_updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const u of updates) {
    if (u.id) {
      updStmt.run(u.weight, u.confidence, u.sample_size, u.observed_lift, now, u.id);
    } else {
      insStmt.run(
        crypto.randomUUID(),
        u.heuristic,
        u.tag,
        u.description,
        u.weight,
        u.confidence,
        u.sample_size,
        u.observed_lift,
        now
      );
    }
  }
}

export function restoreHermesWeightSnapshot(db, snapshotId) {
  const snap = getWeightSnapshot(db, snapshotId);
  if (!snap) throw new Error('Hermes weight snapshot not found');
  return withTransaction(db, () => {
    saveWeightSnapshot(db, { label: `Pre-rollback backup (before restoring ${snap.label})`, trigger: 'pre_rollback' });
    const now = new Date().toISOString();
    const upd = db.prepare(`
      UPDATE hermes_memory
      SET weight = ?, confidence = ?, sample_size = ?, observed_lift = ?, last_updated = ?
      WHERE tag = ?
    `);
    const ins = db.prepare(`
      INSERT OR REPLACE INTO hermes_memory (id, heuristic, tag, description, weight, confidence, sample_size, observed_lift, last_updated)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const w of snap.weights) {
      const res = upd.run(w.weight, w.confidence, w.sample_size, w.observed_lift, now, w.tag);
      if (res.changes === 0) {
        ins.run(w.id || crypto.randomUUID(), w.heuristic, w.tag, w.description, w.weight, w.confidence, w.sample_size, w.observed_lift, now);
      }
    }
    return { snapshotId: snap.id, restored: snap.weights.length, label: snap.label };
  });
}

export function recordClipFeedbackAndLearn(
  db,
  clip,
  {
    decision = 'metrics',
    views = null,
    retention_pct = null,
    ctr_pct = null,
    viewer_rating = null,
    notes = null,
    outcomeScale = 1.0,
    accountId = null,
    platform = null,
  } = {}
) {
  const sourceKind = ['approved', 'rejected'].includes(decision) ? 'editorial' : 'platform_metrics';
  const fb = {
    id: crypto.randomUUID(),
    clip_id: clip.id,
    job_id: clip.job_id,
    decision,
    source_kind: sourceKind,
    views,
    retention_pct,
    ctr_pct,
    viewer_rating,
    notes,
    tags_snapshot: clip.tags,
    hook_words: countHookWords(clip.hook),
    created_at: new Date().toISOString(),
  };
  insertFeedbackRow(db, fb);
  const memory = listHermesMemory(db);
  const baselineViews = sourceKind === 'platform_metrics' ? computeMetricBaseline(db, { accountId, platform }) : 2000;
  const updates = computeFeedbackUpdates({ memory, clip, feedback: fb, outcomeScale, baselineViews });
  if (updates.length > 0) {
    saveWeightSnapshot(db, { label: `Before ${decision}: ${String(clip.hook || '').slice(0, 36)}`, trigger: sourceKind });
    applyMemoryUpdatesToDb(db, updates);
  }
  return updates.length;
}
