import crypto from 'node:crypto';
import { getDataDirs } from '../../paths.js';
import { archiveRemovedClipFiles } from '../../pipeline/reconcile.js';
import { withTransaction } from '../connection.js';
import { serializeClip } from '../serializers.js';
import { updateJob } from './jobs.js';

const UPSERT_CLIP_SQL = `
  INSERT INTO clips (
    id, job_id, batch_index, hook, caption, rationale, excerpt, tags_json, score, base_score, feedback_boost,
    duration_sec, start_sec, end_sec, start_label, end_label, thumbnail_concept, framing_x, subtitle_style, episode_index,
    status, render_status, render_path, render_url, subtitle_path, error_message, created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    batch_index = excluded.batch_index,
    hook = excluded.hook, caption = excluded.caption, rationale = excluded.rationale,
    excerpt = excluded.excerpt,
    tags_json = excluded.tags_json, score = excluded.score, base_score = excluded.base_score,
    feedback_boost = excluded.feedback_boost, duration_sec = excluded.duration_sec,
    start_sec = excluded.start_sec, end_sec = excluded.end_sec,
    start_label = excluded.start_label, end_label = excluded.end_label,
    thumbnail_concept = excluded.thumbnail_concept,
    framing_x = COALESCE(excluded.framing_x, clips.framing_x),
    subtitle_style = COALESCE(excluded.subtitle_style, clips.subtitle_style),
    episode_index = COALESCE(excluded.episode_index, clips.episode_index), status = excluded.status,
    render_status = excluded.render_status, render_path = excluded.render_path,
    render_url = excluded.render_url, subtitle_path = excluded.subtitle_path,
    render_check_json = CASE WHEN excluded.render_path IS NULL THEN NULL ELSE clips.render_check_json END,
    render_checksum = CASE WHEN excluded.render_path IS NULL THEN NULL ELSE clips.render_checksum END,
    error_message = excluded.error_message
`;

function bindClipParams(c, { jobId, batchIndex, status, renderStatus, createdAt }) {
  return [
    c.id,
    jobId,
    batchIndex,
    c.hook,
    c.caption,
    c.rationale || '',
    c.excerpt || '',
    JSON.stringify(c.tags || []),
    c.score,
    c.base_score ?? c.score,
    c.feedback_boost ?? 0,
    c.duration_sec,
    c.start_sec,
    c.end_sec,
    c.start_label,
    c.end_label,
    c.thumbnail_concept || '',
    c.framing_x ?? null,
    c.subtitle_style ?? null,
    c.episode_index ?? null,
    status,
    renderStatus,
    c.render_path || null,
    c.render_url || null,
    c.subtitle_path || null,
    c.error_message || null,
    createdAt,
  ];
}

export function replaceClips(db, jobId, clips, { jobsDir = null, archiveOrphans = true } = {}) {
  const now = new Date().toISOString();

  // Preserve clip identities (and feedback rows) across re-score/retry for matched windows.
  const existing = db.prepare('SELECT id, start_sec, end_sec FROM clips WHERE job_id = ?').all(jobId);
  const usedIds = new Set();
  const assigned = clips.map(c => {
    let id = c.id && existing.some(e => e.id === c.id) && !usedIds.has(c.id) ? c.id : null;
    if (!id) {
      let best = null;
      let bestDist = Infinity;
      for (const e of existing) {
        if (usedIds.has(e.id)) continue;
        const dStart = Math.abs(Number(e.start_sec) - Number(c.start_sec));
        const dEnd = Math.abs(Number(e.end_sec) - Number(c.end_sec));
        if (dStart <= 2 && dEnd <= 3 && dStart + dEnd < bestDist) {
          best = e;
          bestDist = dStart + dEnd;
        }
      }
      id = best ? best.id : (c.id || crypto.randomUUID());
    }
    usedIds.add(id);
    return { ...c, id };
  });
  const removedIds = existing.filter(e => !usedIds.has(e.id)).map(e => e.id);

  withTransaction(db, () => {
    const keepIds = assigned.map(c => c.id);
    if (keepIds.length > 0) {
      const placeholders = keepIds.map(() => '?').join(', ');
      db.prepare(`DELETE FROM clips WHERE job_id = ? AND id NOT IN (${placeholders})`).run(jobId, ...keepIds);
    } else {
      db.prepare('DELETE FROM clips WHERE job_id = ?').run(jobId);
    }
    const stmt = db.prepare(UPSERT_CLIP_SQL);
    for (const c of assigned) {
      stmt.run(...bindClipParams(c, {
        jobId,
        batchIndex: c.batch_index ?? 1,
        status: c.status || 'pending',
        renderStatus: c.render_status || 'queued',
        createdAt: now,
      }));
    }
    updateJob(db, jobId, { clips_generated: assigned.length });
  });
  if (archiveOrphans && removedIds.length > 0) {
    try {
      archiveRemovedClipFiles(jobId, removedIds, { jobsDir: jobsDir || getDataDirs().jobsDir, reason: 'replace-clips' });
    } catch (err) {
      console.warn('[clips] Archive cleanup after replaceClips skipped:', err?.message || err);
    }
  }
  return assigned;
}

export function nextBatchIndex(db, jobId) {
  const row = db.prepare('SELECT COALESCE(MAX(batch_index), 0) AS max_b FROM clips WHERE job_id = ?').get(jobId);
  return Number(row?.max_b || 0) + 1;
}

export function appendClips(db, jobId, clips, batchIndex) {
  const now = new Date().toISOString();
  const inserted = [];
  withTransaction(db, () => {
    const stmt = db.prepare(UPSERT_CLIP_SQL);
    for (const c of clips) {
      const id = c.id || crypto.randomUUID();
      const status = c.status || 'pending';
      const renderStatus = c.render_status || 'not_rendered';
      const excerpt = c.excerpt || '';
      const row = { ...c, id };
      stmt.run(...bindClipParams(row, { jobId, batchIndex, status, renderStatus, createdAt: now }));
      inserted.push({
        ...row,
        job_id: jobId,
        batch_index: batchIndex,
        status,
        render_status: renderStatus,
        excerpt,
        created_at: now,
      });
    }
    const total = db.prepare('SELECT COUNT(*) AS c FROM clips WHERE job_id = ?').get(jobId).c;
    updateJob(db, jobId, { clips_generated: total });
  });
  return inserted;
}

export function getClipById(db, clipId) {
  const row = db.prepare('SELECT * FROM clips WHERE id = ?').get(clipId);
  return row ? serializeClip(row) : null;
}

function renderCheckJsonValue(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

export function updateClipRenderState(db, clipId, { render_status, render_path = undefined, render_url = undefined, subtitle_path = undefined, error_message = undefined, render_check = undefined, render_checksum = undefined } = {}) {
  const sets = [];
  const vals = [];
  if (render_status !== undefined) { sets.push('render_status = ?'); vals.push(render_status); }
  if (render_path !== undefined) { sets.push('render_path = ?'); vals.push(render_path); }
  if (render_url !== undefined) { sets.push('render_url = ?'); vals.push(render_url); }
  if (subtitle_path !== undefined) { sets.push('subtitle_path = ?'); vals.push(subtitle_path); }
  if (error_message !== undefined) { sets.push('error_message = ?'); vals.push(error_message); }

  const checkJson = renderCheckJsonValue(render_check);
  const clearsStaleCheck = render_check === undefined && render_checksum === undefined
    && render_path === null && render_status !== 'rendered';
  if (checkJson !== undefined) { sets.push('render_check_json = ?'); vals.push(checkJson); }
  else if (clearsStaleCheck) { sets.push('render_check_json = NULL'); }
  if (render_checksum !== undefined) { sets.push('render_checksum = ?'); vals.push(render_checksum); }
  else if (clearsStaleCheck) { sets.push('render_checksum = NULL'); }

  if (sets.length === 0) return;
  vals.push(clipId);
  db.prepare(`UPDATE clips SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
}

export function listClips(db, jobId = null) {
  const rows = jobId
    ? db.prepare('SELECT * FROM clips WHERE job_id = ? ORDER BY score DESC').all(jobId)
    : db.prepare('SELECT * FROM clips ORDER BY score DESC').all();
  return rows.map(serializeClip);
}
