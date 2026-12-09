import crypto from 'node:crypto';
import { insertFeedbackRow, listHermesMemory } from '../db/repositories.js';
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

export function computeFeedbackUpdates({ memory, clip, feedback, outcomeScale = 1.0 }) {
  let outcome = 0;
  let signals = 0;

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
    outcome += Math.max(-1, Math.min(1, Math.log((Number(feedback.views) + 1) / 2000) / Math.log(10)));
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

  const touch = (tag, heuristic, description) => {
    const row = memory.find(m => m.tag === tag);
    const prevWeight = row ? Number(row.weight) : 1.0;
    const prevN = row ? Number(row.sample_size) : 0;
    const n = prevN + 1;
    const step = 0.35 / Math.sqrt(n);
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

export function recordClipFeedbackAndLearn(
  db,
  clip,
  { decision = 'metrics', views = null, retention_pct = null, ctr_pct = null, viewer_rating = null, notes = null, outcomeScale = 1.0 } = {}
) {
  const fb = {
    id: crypto.randomUUID(),
    clip_id: clip.id,
    job_id: clip.job_id,
    decision,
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
  const updates = computeFeedbackUpdates({ memory: listHermesMemory(db), clip, feedback: fb, outcomeScale });
  applyMemoryUpdatesToDb(db, updates);
  return updates.length;
}
