function parseJson(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function serializeJob(row) {
  if (!row) return null;
  return {
    ...row,
    clips_generated: Number(row.clips_generated || 0),
    progress_pct: Number(row.progress_pct ?? (row.status === 'done' ? 100 : 0)),
    target_count: Number(row.target_count || 6),
    render_top_n: Number(row.render_top_n ?? 6),
    min_score: Number(row.min_score ?? 55),
    discovery_mode: row.discovery_mode || 'fixed',
    render_policy: row.render_policy || 'top_n',
    hermes_reasoning: row.hermes_reasoning || 'medium',
    hermes_model: row.hermes_model || null,
    source_quality: row.source_quality || '1080',
    subtitle_style: row.subtitle_style || 'karaoke',
    show_hook_banner: row.show_hook_banner == null ? true : Boolean(row.show_hook_banner),
    auto_delete_source: Boolean(row.auto_delete_source),
    whisper_model: row.whisper_model || null,
    whisper_beam_size: row.whisper_beam_size == null ? null : Number(row.whisper_beam_size),
    vocabulary_prompt: row.vocabulary_prompt || null,
    source_language: row.source_language || null,
    brand_kit_id: row.brand_kit_id || null,
    creator_key: row.creator_key || null,
    sport_type: row.sport_type || null,
    rerank_enabled: Boolean(row.rerank_enabled),
  };
}

export function serializeStage(row) {
  return {
    ...row,
    progress: Number(row.progress ?? (row.status === 'done' ? 100 : 0)),
    requires_worker: Boolean(row.requires_worker),
  };
}

export function serializeClip(row) {
  return {
    ...row,
    batch_index: Number(row.batch_index || 1),
    excerpt: row.excerpt || '',
    tags: parseJson(row.tags_json, []),
    score: Number(row.score),
    base_score: Number(row.base_score),
    feedback_boost: Number(row.feedback_boost || 0),
    duration_sec: Number(row.duration_sec),
    start_sec: Number(row.start_sec),
    end_sec: Number(row.end_sec),
    framing_x: row.framing_x == null ? null : Number(row.framing_x),
    subtitle_style: row.subtitle_style || null,
    episode_index: row.episode_index == null ? null : Number(row.episode_index),
    render_check: parseJson(row.render_check_json, null),
    render_checksum: row.render_checksum || null,
  };
}

export function serializeFeedback(row) {
  return {
    ...row,
    tags_snapshot: parseJson(row.tags_snapshot_json, []),
  };
}

export function serializeTranscriptSegment(row, { includeWords = true } = {}) {
  return {
    id: row.id,
    job_id: row.job_id,
    idx: row.idx,
    start_sec: Number(row.start_sec),
    end_sec: Number(row.end_sec),
    text: row.text,
    speaker: row.speaker || null,
    words: includeWords ? parseJson(row.words_json, []) : [],
  };
}
