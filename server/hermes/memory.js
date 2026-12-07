import crypto from 'node:crypto';
import { insertFeedbackRow, listHermesMemory } from '../db/repositories.js';

export function countHookWords(hook) {
  return String(hook || '').trim().split(/\s+/).filter(Boolean).length;
}

export const ALLOWED_TAGS = [
  'laughter_spike',
  'clutch_play',
  'rage_moment',
  'surprise_reveal',
  'storytime',
  'hot_take',
  'quotable_line',
  'chat_explosion',
  'tutorial_tip',
  'meme_reference',
];

const TAG_KEYWORDS = {
  laughter_spike: ['haha', 'laugh', 'funny', 'joke', 'hilarious', 'bro', 'dead', 'lol', 'lmao'],
  clutch_play: ['clutch', 'insane', 'win', 'won', 'ace', 'comeback', 'last second', 'crazy', 'sick'],
  rage_moment: ['what', 'no way', 'impossible', 'hate', 'broken', 'rigged', 'why', 'unbelievable'],
  surprise_reveal: ['wait', 'hold on', 'reveal', 'twist', 'secret', 'shocked', 'actually', 'turns out'],
  storytime: ['remember', 'yesterday', 'story', 'happened', 'told me', 'first time', 'used to'],
  hot_take: ['honestly', 'unpopular', 'overrated', 'underrated', 'everyone thinks', 'truth is', 'better than'],
  quotable_line: ['always', 'never', 'rule', 'secret to', 'best advice', 'lesson'],
  chat_explosion: ['chat', 'everyone', 'look at', 'right now', 'watch this', 'omg'],
  tutorial_tip: ['tip', 'step', 'how to', 'trick', 'setting', 'make sure', 'pro tip', 'guide'],
  meme_reference: ['meme', 'literally', 'pov', 'npc', 'canon', 'sigma', 'vibe'],
};

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function inferTagsFromText(text, preset) {
  const lower = String(text || '').toLowerCase();
  const matched = [];
  for (const [tag, words] of Object.entries(TAG_KEYWORDS)) {
    if (words.some(w => new RegExp(`\\b${escapeRegExp(w)}\\b`).test(lower))) {
      matched.push(tag);
    }
  }
  if (matched.length === 0) {
    if (preset === 'podcast') matched.push('hot_take', 'quotable_line');
    else if (preset === 'reaction') matched.push('surprise_reveal', 'quotable_line');
    else matched.push('storytime', 'quotable_line');
  }
  return matched.slice(0, 3);
}

export function buildHookFromText(text, preset) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) {
    return preset === 'podcast' ? 'The point nobody expected' : 'Watch this moment closely';
  }
  const words = clean.split(' ').slice(0, 6);
  let hook = words.join(' ').replace(/[,.;:]+$/, '');
  if (hook.length > 52) hook = hook.slice(0, 49).trim() + '...';
  return hook;
}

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

export function computeFeedbackUpdates({ memory, clip, feedback }) {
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
  outcome = Math.max(-1, Math.min(1, outcome / signals));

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

export function recordClipFeedbackAndLearn(db, clip, { decision = 'metrics', views = null, retention_pct = null, ctr_pct = null, viewer_rating = null, notes = null } = {}) {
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
  const updates = computeFeedbackUpdates({ memory: listHermesMemory(db), clip, feedback: fb });
  applyMemoryUpdatesToDb(db, updates);
  return updates.length;
}
