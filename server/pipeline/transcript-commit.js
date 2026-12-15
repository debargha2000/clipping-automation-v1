import { replaceTranscript } from '../db/repos/jobs.js';

export function commitTranscriptPayload(db, jobId, payload) {
  const segments = Array.isArray(payload?.segments) ? payload.segments : [];
  if (segments.length === 0) {
    throw new Error('No speech detected in this video (0 transcript segments). ClipSmith needs spoken dialogue to select clips and sync captions — check the source has clear speech, or try a different section/file.');
  }
  const valid = segments.every(segment => {
    const start = Number(segment?.start ?? segment?.start_sec);
    const end = Number(segment?.end ?? segment?.end_sec);
    return Number.isFinite(start) && Number.isFinite(end) && end > start && Boolean(String(segment?.text || '').trim());
  });
  if (!valid) throw new Error('Transcription returned malformed segments; the previous transcript was preserved.');
  replaceTranscript(db, jobId, segments);
  return segments;
}
