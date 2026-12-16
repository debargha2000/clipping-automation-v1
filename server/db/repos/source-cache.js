import fs from 'node:fs';
import { serializeJob } from '../serializers.js';

const QUALITY_HEIGHT = { '360': 360, '480': 480, '720': 720, '1080': 1080 };

export function findReusableSourceJob(
  db,
  sourceKey,
  excludeJobId = null,
  {
    minHeight = 0,
    whisperModel = null,
    whisperBeamSize = null,
    vocabularyPrompt = null,
    sourceLanguage = null,
    expectedDurationSec = null,
  } = {}
) {
  if (!sourceKey) return null;
  const rows = db.prepare(`
    SELECT j.*, (SELECT COUNT(*) FROM transcript_segments ts WHERE ts.job_id = j.id) AS seg_count
    FROM jobs j
    WHERE j.source_key = ? AND j.source_path IS NOT NULL
    ORDER BY j.created_at DESC
  `).all(sourceKey);
  for (const r of rows) {
    if (excludeJobId && r.id === excludeJobId) continue;
    if (minHeight > 0) {
      const actualH = Number(r.video_height || QUALITY_HEIGHT[r.source_quality] || 0);
      if (actualH > 0 && actualH < minHeight * 0.9) continue;
    }
    if (expectedDurationSec > 0 && Number(r.duration_sec) > 0) {
      if (Math.abs(Number(r.duration_sec) - Number(expectedDurationSec)) > 2.5) continue;
    }
    if (whisperModel && (r.whisper_model || 'base') !== whisperModel) continue;
    if (whisperBeamSize != null && Number(r.whisper_beam_size ?? 1) !== Number(whisperBeamSize)) continue;
    if (vocabularyPrompt !== undefined && whisperModel && (r.vocabulary_prompt || '') !== (vocabularyPrompt || '')) continue;
    if (sourceLanguage !== undefined && whisperModel && (r.source_language || '') !== (sourceLanguage || '')) continue;
    if (r.source_path && fs.existsSync(r.source_path)) {
      return { ...serializeJob(r), seg_count: Number(r.seg_count || 0) };
    }
  }
  return null;
}
