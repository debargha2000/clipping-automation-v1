import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runProcess } from '../infra/process.js';
import { PROJECT_ROOT, resolveBinaries } from '../paths.js';

/**
 * Runs local acoustic speaker diarization (pyannote when installed+authed, otherwise PyAV+NumPy
 * spectral cosine clustering) and assigns SPEAKER_00..N labels onto transcript segments.
 */
export async function diarizeTranscriptSegments({ audioPath, segments, maxSpeakers = 4, onChild = null }) {
  if (!Array.isArray(segments) || segments.length === 0) return { diarized: false, engine: 'none', speakers: [], segments };
  const { python } = resolveBinaries();
  if (!python || !audioPath || !fs.existsSync(audioPath)) {
    return { diarized: false, engine: 'none', speakers: [], segments };
  }

  const tmpJson = path.join(os.tmpdir(), `clipsmith-diarize-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  try {
    fs.writeFileSync(tmpJson, JSON.stringify(segments), 'utf8');
    const script = path.join(PROJECT_ROOT, 'scripts', 'diarize.py');
    const res = await runProcess(python, [script, path.resolve(audioPath), tmpJson, String(maxSpeakers)], {
      onChild, timeoutMs: 120_000,
    });
    if (res.code !== 0 || !res.stdout.trim()) {
      return { diarized: false, engine: 'fallback', speakers: [], segments };
    }
    const parsed = JSON.parse(res.stdout.trim());
    if (Array.isArray(parsed?.segments) && parsed.segments.length === segments.length) {
      return {
        diarized: true,
        engine: parsed.engine || 'numpy',
        speakers: parsed.speakers || [],
        segments: parsed.segments,
      };
    }
  } catch {
    // Non-fatal fallback: keep segments undiarized rather than aborting pipeline.
  } finally {
    try { fs.rmSync(tmpJson, { force: true }); } catch {}
  }
  return { diarized: false, engine: 'fallback', speakers: [], segments };
}
