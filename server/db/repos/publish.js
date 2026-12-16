import crypto from 'node:crypto';
import { withTransaction } from '../connection.js';

function parseJson(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function serializePublishTarget(row) {
  if (!row) return null;
  return {
    ...row,
    priority_tier: Number(row.priority_tier || 2),
    attempts: Number(row.attempts || 0),
    max_attempts: Number(row.max_attempts || 5),
    options: parseJson(row.options_json, {}),
  };
}

export function computeTargetIdempotencyKey(clipId, accountId) {
  return crypto.createHash('sha256').update(`${clipId}:${accountId}`).digest('hex');
}

export function insertPublishTargetsBatch(db, items) {
  const now = new Date().toISOString();
  const created = [];
  withTransaction(db, () => {
    const stmt = db.prepare(`
      INSERT INTO publish_targets (
        id, job_id, clip_id, account_id, platform, idempotency_key, priority_tier,
        rendered_title, rendered_caption, caption_hash, clip_revision_hash, options_json, status,
        scheduled_at, max_attempts, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(clip_id, account_id) DO NOTHING
    `);
    for (const item of items) {
      const id = crypto.randomUUID();
      const idem = computeTargetIdempotencyKey(item.clip_id, item.account_id);
      const res = stmt.run(
        id,
        item.job_id,
        item.clip_id,
        item.account_id,
        item.platform,
        idem,
        Number(item.priority_tier || 2),
        item.rendered_title || '',
        item.rendered_caption || '',
        item.caption_hash || '',
        item.clip_revision_hash || null,
        JSON.stringify(item.options || {}),
        item.scheduled_at ? 'scheduled' : 'pending',
        item.scheduled_at || null,
        Number(item.max_attempts || 5),
        now,
        now
      );
      if (res.changes > 0) created.push(getPublishTarget(db, id));
      else created.push(getPublishTargetByClipAccount(db, item.clip_id, item.account_id));
    }
  });
  return created.filter(Boolean);
}

export function getPublishTarget(db, id) {
  return serializePublishTarget(db.prepare('SELECT * FROM publish_targets WHERE id = ?').get(id));
}

export function getPublishTargetByClipAccount(db, clipId, accountId) {
  return serializePublishTarget(db.prepare('SELECT * FROM publish_targets WHERE clip_id = ? AND account_id = ?').get(clipId, accountId));
}

export function listPublishTargets(db, { jobId = null, accountId = null, status = null, limit = 200 } = {}) {
  const conds = [];
  const params = [];
  if (jobId) { conds.push('pt.job_id = ?'); params.push(jobId); }
  if (accountId) { conds.push('pt.account_id = ?'); params.push(accountId); }
  if (status && status !== 'all') { conds.push('pt.status = ?'); params.push(status); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = db.prepare(`
    SELECT pt.*, sa.handle AS account_handle, sa.display_name AS account_name, c.hook AS clip_hook
    FROM publish_targets pt
    JOIN social_accounts sa ON sa.id = pt.account_id
    JOIN clips c ON c.id = pt.clip_id
    ${where}
    ORDER BY COALESCE(pt.scheduled_at, pt.created_at) ASC
    LIMIT ?
  `).all(...params, Math.max(1, Math.min(500, Number(limit) || 200)));
  return rows.map(serializePublishTarget);
}

const TARGET_PATCHABLE = new Set([
  'priority_tier', 'rendered_title', 'rendered_caption', 'caption_hash', 'options_json',
  'public_object_key', 'public_media_url', 'status', 'scheduled_at', 'next_retry_at',
  'published_at', 'remote_id', 'permalink', 'attempts', 'last_error_code', 'last_error', 'locked_until',
]);

export function updatePublishTarget(db, id, patch) {
  const fields = [];
  const values = [];
  for (const [k, v] of Object.entries(patch || {})) {
    if (!TARGET_PATCHABLE.has(k)) continue;
    fields.push(`${k} = ?`);
    values.push(k === 'options_json' && typeof v !== 'string' ? JSON.stringify(v) : v);
  }
  fields.push('updated_at = ?');
  values.push(new Date().toISOString(), id);
  db.prepare(`UPDATE publish_targets SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  return getPublishTarget(db, id);
}

export function findDuePublishTargets(db, nowIso = new Date().toISOString(), limit = 25) {
  return db.prepare(`
    SELECT pt.*
    FROM publish_targets pt
    JOIN social_accounts sa ON sa.id = pt.account_id
    WHERE sa.status = 'active'
      AND (pt.locked_until IS NULL OR pt.locked_until < ?)
      AND (
        (pt.status IN ('pending', 'scheduled') AND (pt.scheduled_at IS NULL OR pt.scheduled_at <= ?))
        OR (pt.status = 'failed' AND pt.next_retry_at IS NOT NULL AND pt.next_retry_at <= ?)
      )
    ORDER BY pt.priority_tier ASC, COALESCE(pt.scheduled_at, pt.created_at) ASC
    LIMIT ?
  `).all(nowIso, nowIso, nowIso, limit).map(serializePublishTarget);
}

export function claimPublishTarget(db, id, nowIso, leaseUntil) {
  const result = db.prepare(`
    UPDATE publish_targets
    SET status = 'uploading', attempts = COALESCE(attempts, 0) + 1, locked_until = ?, updated_at = ?
    WHERE id = ? AND status IN ('pending', 'scheduled', 'failed')
      AND (locked_until IS NULL OR locked_until < ?)
  `).run(leaseUntil, nowIso, id, nowIso);
  return result.changes === 1 ? getPublishTarget(db, id) : null;
}

export function recoverInterruptedPublishTargets(db) {
  const now = new Date().toISOString();
  const stale = db.prepare(`
    SELECT id, remote_id, options_json FROM publish_targets
    WHERE status IN ('uploading', 'processing_remote', 'verifying')
  `).all();
  let recovered = 0;
  for (const row of stale) {
    const opts = parseJson(row.options_json, {});
    const hasRemoteProgress = Boolean(row.remote_id || opts.container_id || opts.publish_id || opts.video_id);
    updatePublishTarget(db, row.id, {
      status: hasRemoteProgress ? 'scheduled' : 'pending',
      locked_until: null,
      last_error: 'Recovered after server restart; checking remote status before retry.',
      scheduled_at: now,
    });
    recovered++;
  }
  return recovered;
}

export function recordPublishAttempt(db, attempt) {
  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO publish_attempts (
      id, target_id, attempt_num, phase, started_at, finished_at,
      http_status, quota_units, provider_code, provider_message, outcome, container_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    attempt.target_id,
    Number(attempt.attempt_num || 1),
    attempt.phase,
    attempt.started_at || new Date().toISOString(),
    attempt.finished_at || new Date().toISOString(),
    attempt.http_status ?? null,
    Number(attempt.quota_units || 0),
    attempt.provider_code || null,
    attempt.provider_message || null,
    attempt.outcome,
    attempt.container_id || null
  );
  return id;
}

export function listPublishAttempts(db, targetId) {
  return db.prepare('SELECT * FROM publish_attempts WHERE target_id = ? ORDER BY attempt_num ASC, started_at ASC').all(targetId);
}

export function insertPublishMetric(db, m) {
  const id = crypto.randomUUID();
  const now = m.captured_at || new Date().toISOString();
  db.prepare(`
    INSERT INTO publish_metrics (
      id, target_id, clip_id, account_id, platform, views, likes, comments, shares,
      retention_pct, ctr_pct, viewer_rating, source, captured_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, m.target_id, m.clip_id, m.account_id, m.platform,
    m.views ?? null, m.likes ?? null, m.comments ?? null, m.shares ?? null,
    m.retention_pct ?? null, m.ctr_pct ?? null, m.viewer_rating ?? null,
    m.source || 'manual', now
  );
  return id;
}

export function summarizeFleetYield(db, windowDays = 30) {
  const cutoff = new Date(Date.now() - windowDays * 86_400_000).toISOString();
  return db.prepare(`
    SELECT
      sa.id AS account_id, sa.platform, sa.handle, sa.display_name, sa.status,
      SUM(CASE WHEN pt.status = 'published' THEN 1 ELSE 0 END) AS published_count,
      SUM(CASE WHEN pt.status = 'dead_letter' THEN 1 ELSE 0 END) AS dead_letter_count,
      AVG(pm.views) AS avg_views,
      AVG(pm.retention_pct) AS avg_retention_pct,
      AVG(pm.ctr_pct) AS avg_ctr_pct
    FROM social_accounts sa
    LEFT JOIN publish_targets pt ON pt.account_id = sa.id AND pt.updated_at >= ?
    LEFT JOIN publish_metrics pm ON pm.target_id = pt.id AND pm.captured_at >= ?
    GROUP BY sa.id
    ORDER BY sa.platform ASC, published_count DESC
  `).all(cutoff, cutoff);
}
