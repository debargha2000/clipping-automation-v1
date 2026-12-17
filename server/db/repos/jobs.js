import crypto from 'node:crypto';
import { VALID_REASONING_SET } from '../../hermes/capabilities.js';
import { withTransaction } from '../connection.js';
import { COUNT_LIMITS, PIPELINE_STAGE_DEFS } from '../constants.js';
import { serializeClip, serializeJob, serializeStage, serializeTranscriptSegment } from '../serializers.js';
export { findReusableSourceJob } from './source-cache.js';

function clampInteger(rawValue, { min, max, fallback }) {
  if (rawValue === undefined || rawValue === null || rawValue === '') return fallback;
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

const JOB_PATCHABLE_COLUMNS = new Set([
  'source_type', 'stream_url', 'source_path', 'source_key', 'title', 'preset', 'reframe_mode',
  'discovery_mode', 'render_policy', 'render_top_n', 'min_score', 'brand_kit_id', 'voiceover_json', 'workspace_id',
  'creator_key', 'sport_type', 'rerank_enabled',
  'hermes_reasoning', 'hermes_model', 'source_quality', 'subtitle_style', 'show_hook_banner', 'auto_delete_source',
  'whisper_model', 'whisper_beam_size', 'vocabulary_prompt', 'source_language',
  'target_count', 'status', 'current_stage', 'error_message', 'duration_sec',
  'video_width', 'video_height', 'clips_generated', 'progress_pct',
]);

const STAGE_PATCHABLE_COLUMNS = new Set(['status', 'progress', 'error', 'note', 'started_at', 'finished_at']);
const STAGE_WEIGHTS = { ingest: 15, transcribe: 25, score: 25, cut: 5, edit: 5, render: 20, package: 5 };

export function createJobRecord(db, {
  source_type,
  stream_url = null,
  source_path = null,
  source_key = null,
  title,
  preset,
  reframe_mode,
  discovery_mode = 'fixed',
  render_policy = 'top_n',
  render_top_n = 6,
  min_score = 55,
  hermes_reasoning = 'medium',
  hermes_model = null,
  source_quality = '1080',
  subtitle_style = 'karaoke',
  show_hook_banner = true,
  auto_delete_source = false,
  vocabulary_prompt = null,
  source_language = null,
  brand_kit_id = null,
  workspace_id = null,
  creator_key = null,
  sport_type = null,
  rerank_enabled = false,
  target_count,
}) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const mode = ['all_best', 'episodic'].includes(discovery_mode) ? discovery_mode : 'fixed';
  const policy = ['top_n', 'on_demand', 'all'].includes(render_policy) ? render_policy : 'top_n';
  const topN = clampInteger(render_top_n ?? 6, {
    min: COUNT_LIMITS.RENDER_TOP_N_MIN,
    max: COUNT_LIMITS.RENDER_TOP_N_MAX,
    fallback: 6,
  });
  const minScore = clampInteger(min_score ?? 55, {
    min: COUNT_LIMITS.MIN_SCORE_MIN,
    max: COUNT_LIMITS.MIN_SCORE_MAX,
    fallback: 55,
  });
  const rawReasoning = String(hermes_reasoning || 'medium').trim().toLowerCase();
  const reasoning = VALID_REASONING_SET.has(rawReasoning) ? rawReasoning : 'medium';
  const modelClean = hermes_model ? String(hermes_model).trim().slice(0, 120) : null;
  const qualityClean = ['360', '480', '720', '1080'].includes(source_quality) ? source_quality : '1080';
  const subStyle = ['karaoke', 'bold', 'clean', 'pop', 'glow', 'box', 'highlight', 'animated'].includes(subtitle_style) ? subtitle_style : 'karaoke';
  const hookFlag = show_hook_banner === false ? 0 : 1;
  const autoDeleteFlag = auto_delete_source === true || auto_delete_source === 1 ? 1 : 0;
  const vocabClean = vocabulary_prompt ? String(vocabulary_prompt).trim().slice(0, 500) || null : null;
  const langClean = source_language && String(source_language).trim().toLowerCase() !== 'auto'
    ? String(source_language).trim().toLowerCase().slice(0, 12)
    : null;
  const count = clampInteger(target_count ?? COUNT_LIMITS.TARGET_COUNT_DEFAULT, {
    min: COUNT_LIMITS.TARGET_COUNT_MIN,
    max: COUNT_LIMITS.TARGET_COUNT_MAX,
    fallback: COUNT_LIMITS.TARGET_COUNT_DEFAULT,
  });

  db.prepare(`
    INSERT INTO jobs (
      id, source_type, stream_url, source_path, source_key, title, preset, reframe_mode,
      discovery_mode, render_policy, render_top_n, min_score,
      hermes_reasoning, hermes_model, source_quality, subtitle_style, show_hook_banner, auto_delete_source,
      vocabulary_prompt, source_language, brand_kit_id, workspace_id, creator_key, sport_type, rerank_enabled,
      target_count, status, current_stage, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 'ingest', ?, ?)
  `).run(
    id,
    source_type || 'url',
    stream_url ?? '',
    source_path || null,
    source_key || null,
    title || 'Untitled stream',
    preset || 'gaming',
    reframe_mode || 'blur_fit',
    mode,
    policy,
    topN,
    minScore,
    reasoning,
    modelClean,
    qualityClean,
    subStyle,
    hookFlag,
    autoDeleteFlag,
    vocabClean,
    langClean,
    brand_kit_id || null,
    workspace_id || null,
    creator_key ? String(creator_key).slice(0, 120) : null,
    sport_type ? String(sport_type).slice(0, 40) : null,
    rerank_enabled ? 1 : 0,
    count,
    now,
    now
  );

  const insertStage = db.prepare(`
    INSERT INTO pipeline_stages (id, job_id, position, key, label, requires_worker, note, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'queued')
  `);
  PIPELINE_STAGE_DEFS.forEach((s, idx) => {
    insertStage.run(crypto.randomUUID(), id, idx, s.key, s.label, s.requires_worker ? 1 : 0, s.note);
  });

  return getJobBundle(db, id);
}

export function getJobBundle(db, id, { includeWords = true, includeTranscript = true, includeRuns = true } = {}) {
  const job = serializeJob(db.prepare('SELECT * FROM jobs WHERE id = ?').get(id));
  if (!job) return null;
  const stages = db.prepare('SELECT * FROM pipeline_stages WHERE job_id = ? ORDER BY position ASC').all(id).map(serializeStage);
  const clips = db.prepare('SELECT * FROM clips WHERE job_id = ? ORDER BY score DESC, start_sec ASC').all(id).map(serializeClip);
  const transcript = includeTranscript
    ? db.prepare('SELECT * FROM transcript_segments WHERE job_id = ? ORDER BY idx ASC').all(id).map(r => serializeTranscriptSegment(r, { includeWords }))
    : [];
  const hermesRuns = includeRuns
    ? db.prepare('SELECT * FROM hermes_runs WHERE job_id = ? ORDER BY created_at DESC LIMIT 10').all(id)
    : [];
  return { job, stages, clips, transcript, hermesRuns };
}

export function listJobs(db, { workspaceId = null } = {}) {
  const rows = workspaceId
    ? db.prepare('SELECT * FROM jobs WHERE workspace_id = ? ORDER BY created_at DESC').all(workspaceId)
    : db.prepare('SELECT * FROM jobs ORDER BY created_at DESC').all();
  return rows.map(serializeJob);
}

export function updateStage(db, jobId, key, patch) {
  const normalized = { ...patch };
  if (normalized.status === 'done' && normalized.progress == null) normalized.progress = 100;
  if (normalized.status === 'queued' && normalized.progress == null) normalized.progress = 0;
  if (normalized.progress != null) {
    normalized.progress = Math.max(0, Math.min(100, Math.round(Number(normalized.progress) || 0)));
  }
  const fields = [];
  const vals = [];
  for (const [k, v] of Object.entries(normalized)) {
    if (!STAGE_PATCHABLE_COLUMNS.has(k)) throw new Error(`updateStage: column not allowed: ${k}`);
    fields.push(`${k} = ?`);
    vals.push(v);
  }
  if (fields.length === 0) return;
  vals.push(jobId, key);
  db.prepare(`UPDATE pipeline_stages SET ${fields.join(', ')} WHERE job_id = ? AND key = ?`).run(...vals);

  const stageRows = db.prepare('SELECT key, status, progress FROM pipeline_stages WHERE job_id = ?').all(jobId);
  if (stageRows.length > 0) {
    let weighted = 0;
    let totalW = 0;
    for (const r of stageRows) {
      const w = STAGE_WEIGHTS[r.key] ?? 10;
      const pct = r.status === 'done' ? 100 : Math.max(0, Math.min(100, Number(r.progress || 0)));
      weighted += w * pct;
      totalW += w;
    }
    const overallPct = totalW > 0 ? Math.round(weighted / totalW) : 0;
    db.prepare('UPDATE jobs SET progress_pct = ? WHERE id = ?').run(overallPct, jobId);
  }
}

export function updateJob(db, jobId, patch) {
  const fields = [];
  const vals = [];
  for (const [k, v] of Object.entries(patch)) {
    if (!JOB_PATCHABLE_COLUMNS.has(k)) throw new Error(`updateJob: column not allowed: ${k}`);
    fields.push(`${k} = ?`);
    vals.push(v);
  }
  fields.push('updated_at = ?');
  vals.push(new Date().toISOString());
  vals.push(jobId);
  db.prepare(`UPDATE jobs SET ${fields.join(', ')} WHERE id = ?`).run(...vals);
}

export function replaceTranscript(db, jobId, segments) {
  withTransaction(db, () => {
    db.prepare('DELETE FROM transcript_segments WHERE job_id = ?').run(jobId);
    const stmt = db.prepare(`
      INSERT INTO transcript_segments (id, job_id, idx, start_sec, end_sec, text, words_json, speaker)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    segments.forEach((s, idx) => {
      stmt.run(
        crypto.randomUUID(),
        jobId,
        idx,
        Number(s.start ?? s.start_sec ?? 0),
        Number(s.end ?? s.end_sec ?? 0),
        String(s.text || '').trim(),
        JSON.stringify(s.words || []),
        s.speaker ? String(s.speaker) : null
      );
    });
  });
}
