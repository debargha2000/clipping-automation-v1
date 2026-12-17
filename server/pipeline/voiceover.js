import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../config.js';
import { runProcess } from '../infra/process.js';
import { assertPublicSourceUrl } from '../infra/url-guard.js';
import { getDataDirs, PROJECT_ROOT, resolveBinaries } from '../paths.js';
import { probeMedia } from './probe.js';

export function buildVoiceoverScript({ clip, transcript = [], maxWords = 65 } = {}) {
  const fromClip = String(clip?.excerpt || '').trim();
  const lines = fromClip
    ? [fromClip]
    : (transcript || []).filter(s => Number(s.end_sec ?? s.end) > Number(clip?.start_sec || 0) && Number(s.start_sec ?? s.start) < Number(clip?.end_sec || 0)).map(s => s.text);
  const raw = [String(clip?.hook || '').trim(), ...lines].filter(Boolean).join('. ');
  const words = raw.split(/\s+/).filter(Boolean).slice(0, maxWords);
  return words.join(' ').trim();
}

async function synthesizeViaNvidiaNim({ text, outWav, apiKey, voice = 'English-US.Female-1', language = 'en-US', fetchFn = fetch }) {
  const endpoint = process.env.NVIDIA_TTS_URL || 'https://integrate.api.nvidia.com/v1/audio/speech';
  await assertPublicSourceUrl(endpoint, { allowPrivate: getConfig().server.allowPrivateUrls });
  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ input: text, voice, language, response_format: 'wav' }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`NVIDIA NIM TTS HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length <= 64) throw new Error('NVIDIA NIM TTS returned empty audio');
  fs.mkdirSync(path.dirname(outWav), { recursive: true });
  fs.writeFileSync(outWav, buf);
  return { engine: 'nvidia_nim', path: outWav };
}

export function buildAtempoChain(speedRatio) {
  let r = Number(speedRatio) || 1;
  r = Math.max(0.5, Math.min(4.0, r));
  if (Math.abs(r - 1.0) < 0.03) return '';
  const stages = [];
  while (r > 2.0) { stages.push('atempo=2.0'); r /= 2.0; }
  while (r < 0.5) { stages.push('atempo=0.5'); r /= 0.5; }
  stages.push(`atempo=${r.toFixed(3)}`);
  return stages.join(',');
}

export function getActiveVoiceoverForClip(db, clipId) {
  const row = db.prepare('SELECT * FROM voiceover_tracks WHERE clip_id = ? ORDER BY created_at DESC LIMIT 1').get(clipId);
  if (!row || !row.audio_path || !fs.existsSync(row.audio_path)) return null;
  return row;
}

export function deleteVoiceoverForClip(db, clipId) {
  const rows = db.prepare('SELECT audio_path FROM voiceover_tracks WHERE clip_id = ?').all(clipId);
  db.prepare('DELETE FROM voiceover_tracks WHERE clip_id = ?').run(clipId);
  for (const r of rows) {
    try { if (r.audio_path && fs.existsSync(r.audio_path)) fs.rmSync(r.audio_path, { force: true }); } catch {}
  }
  return rows.length;
}

export async function generateClipVoiceover(db, {
  clip,
  scriptText = null,
  transcript = [],
  language = 'en',
  voice = 'default',
  duckDb = -14,
  jobsDir = null,
  fetchFn = fetch,
} = {}) {
  const text = String(scriptText || buildVoiceoverScript({ clip, transcript }) || clip?.hook || clip?.caption || '').trim();
  if (!text) throw new Error('Voice-over script text is required.');

  const outDir = path.join(jobsDir || getDataDirs().jobsDir, clip.job_id, 'voiceover');
  fs.mkdirSync(outDir, { recursive: true });
  const outWav = path.join(outDir, `${clip.id}.wav`);
  const cfg = getConfig().studio;
  let parsed = null;
  if (cfg.nvidiaApiKey && !process.env.CLIPSMITH_TTS_ALLOW_SYNTH) {
    try {
      parsed = await synthesizeViaNvidiaNim({ text, outWav, apiKey: cfg.nvidiaApiKey, voice, language, fetchFn });
    } catch { parsed = null; }
  }
  if (!parsed) {
    const { python } = resolveBinaries();
    if (!python) throw new Error('Python environment required for voice-over synthesis.');
    const script = path.join(PROJECT_ROOT, 'scripts', 'tts.py');
    const res = await runProcess(python, [script, text, outWav, voice], {
      timeoutMs: 60_000,
      env: { ...(cfg.piperBin ? { PIPER_BIN: cfg.piperBin } : {}) },
    });
    if (res.code !== 0 || !fs.existsSync(outWav)) {
      throw new Error(`TTS synthesis failed: ${(res.stderr || res.stdout).slice(-300)}`);
    }
    try { parsed = JSON.parse(res.stdout.trim()); } catch { parsed = { engine: 'tts' }; }
  }

  let durSec = 0;
  try {
    const meta = await probeMedia(outWav);
    durSec = Number(meta.durationSec) || 0;
  } catch {}
  if (durSec <= 0) {
    const bytes = fs.statSync(outWav).size;
    durSec = Math.max(0.5, (bytes - 44) / 32000);
  }

  deleteVoiceoverForClip(db, clip.id);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const cleanDuck = Math.max(-30, Math.min(-3, Number(duckDb) || -14));
  db.prepare(`
    INSERT INTO voiceover_tracks (id, clip_id, engine, language, voice, script_text, audio_path, duration_sec, duck_db, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, clip.id, parsed.engine || 'tts', String(language).slice(0, 12), String(voice).slice(0, 60), text.slice(0, 2000), outWav, Number(durSec.toFixed(2)), cleanDuck, now);
  return db.prepare('SELECT * FROM voiceover_tracks WHERE id = ?').get(id);
}
