import fs from 'node:fs';
import path from 'node:path';
import { runProcess, removeFileSafeSync, renameWithRetrySync } from '../infra/process.js';
import { getDataDirs, PROJECT_ROOT, resolveBinaries } from '../paths.js';

/**
 * Applies Wav2Lip neural lip-sync when WAV2LIP_DIR+checkpoint exist, otherwise PyAV+NumPy
 * speech-envelope viseme articulation muxed cleanly with dubbed WAV via FFmpeg.
 */
export async function runLipSyncDubbing({
  db,
  clip,
  videoPath,
  audioPath,
  jobsDir = null,
  onChild = null,
} = {}) {
  const { python, ffmpeg } = resolveBinaries();
  if (!python) throw new Error('Python environment required for lip-sync dubbing.');
  if (!videoPath || !fs.existsSync(videoPath)) throw new Error(`Clip video not found for lip-sync: ${videoPath}`);
  if (!audioPath || !fs.existsSync(audioPath)) throw new Error(`Dubbed WAV not found for lip-sync: ${audioPath}`);

  const dir = path.join(jobsDir || getDataDirs().jobsDir, clip.job_id, 'voiceover');
  fs.mkdirSync(dir, { recursive: true });
  const rawSilent = path.join(dir, `${clip.id}.lipsync.raw.mp4`);
  const finalOut = path.join(dir, `${clip.id}.lipsync.mp4`);

  const script = path.join(PROJECT_ROOT, 'scripts', 'lipsync.py');
  const res = await runProcess(python, [script, path.resolve(videoPath), path.resolve(audioPath), path.resolve(rawSilent)], {
    onChild, timeoutMs: 180_000,
  });
  if (res.code !== 0 || !fs.existsSync(rawSilent)) {
    throw new Error(`Lip-sync processing failed: ${(res.stderr || res.stdout).slice(-300)}`);
  }
  let info = { engine: 'envelope_viseme', framesProcessed: 0, mouthRoiDetected: false };
  try { info = JSON.parse(res.stdout.trim()); } catch {}

  if (ffmpeg) {
    const tmpMux = path.join(dir, `${clip.id}.lipsync.mux.mp4`);
    const mux = await runProcess(ffmpeg, [
      '-y', '-i', rawSilent, '-i', path.resolve(audioPath),
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-shortest', tmpMux,
    ], { onChild, timeoutMs: 60_000 });
    removeFileSafeSync(rawSilent);
    if (mux.code === 0 && fs.existsSync(tmpMux)) renameWithRetrySync(tmpMux, finalOut);
    else { removeFileSafeSync(tmpMux); throw new Error(`Lip-sync audio mux failed: ${mux.stderr.slice(-250)}`); }
  } else {
    renameWithRetrySync(rawSilent, finalOut);
  }

  if (db) {
    db.prepare('UPDATE voiceover_tracks SET lipsync_path = ? WHERE clip_id = ?').run(finalOut, clip.id);
  }
  return { ...info, lipsyncPath: finalOut };
}

