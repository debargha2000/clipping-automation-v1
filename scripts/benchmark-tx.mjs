import fs from 'node:fs';
import path from 'node:path';
import { runProcess } from '../server/infra/process.js';
import { characterErrorRate, wordErrorRate, wordTimingQuality } from '../server/infra/benchmark-metrics.js';
import { PROJECT_ROOT, resolveBinaries } from '../server/paths.js';

const REFERENCE_SENTENCES = [
  'Welcome to ClipSmith. First here is an unbelievable clutch tip that wins every match.',
  'Honestly nobody talks about this surprise reveal in streaming setup.',
  'Finally drop a comment if that secret trick helped you today.',
];

export async function transcribeReferenceAudio({ inputPath, reference, tmpDir, tag }) {
  const { ffmpeg, python } = resolveBinaries();
  if (!ffmpeg) throw new Error('ffmpeg binary not found');
  if (!python) throw new Error('Python (.venv) binary not found');
  const safeTag = String(tag || 'case').replace(/[^a-zA-Z0-9-_]+/g, '-');
  const wav16 = path.join(tmpDir, `bench-${safeTag}-16k.wav`);
  const outJson = path.join(tmpDir, `bench-${safeTag}-transcript.json`);

  const convRes = await runProcess(ffmpeg, ['-y', '-i', inputPath, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav16]);
  if (convRes.code !== 0) throw new Error(`16kHz conversion failed: ${convRes.stderr.slice(-300)}`);

  const model = String(process.env.WHISPER_MODEL || 'base').trim() || 'base';
  const startedAt = Date.now();
  const txRes = await runProcess(python, [path.join(PROJECT_ROOT, 'scripts', 'transcribe.py'), wav16, outJson, model]);
  const wallSec = (Date.now() - startedAt) / 1000;
  if (txRes.code !== 0 || !fs.existsSync(outJson)) throw new Error(`transcription failed: ${(txRes.stderr || txRes.stdout).slice(-400)}`);

  const payload = JSON.parse(fs.readFileSync(outJson, 'utf8'));
  const hypothesis = (payload.segments || []).map(s => s.text).join(' ');
  const words = (payload.segments || []).flatMap(s => s.words || []);
  const durationSec = Number(payload.duration || 0);
  return {
    model,
    language: payload.language || null,
    durationSec,
    wallSec: Number(wallSec.toFixed(2)),
    realtimeFactor: durationSec > 0 ? Number((durationSec / Math.max(wallSec, 0.01)).toFixed(3)) : null,
    segments: (payload.segments || []).length,
    wer: wordErrorRate(reference, hypothesis),
    cer: characterErrorRate(reference, hypothesis),
    wordTiming: wordTimingQuality(words),
  };
}

export async function benchmarkTranscription({ tmpDir }) {
  if (process.platform !== 'win32') {
    return { skipped: true, reason: 'transcription benchmark speech synthesis requires Windows (System.Speech)' };
  }
  const reference = REFERENCE_SENTENCES.join(' ');
  const speechWav = path.join(tmpDir, 'bench-speech.wav');
  const script = [
    'Add-Type -AssemblyName System.Speech;',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;',
    '$s.Rate = 0;',
    `$s.SetOutputToWaveFile('${speechWav.replace(/'/g, "''")}');`,
    `$s.Speak('${reference.replace(/'/g, "''")}');`,
    '$s.Dispose();',
  ].join(' ');
  const synthRes = await runProcess('powershell.exe', ['-NoProfile', '-Command', script]);
  if (synthRes.code !== 0) throw new Error(`speech synthesis failed: ${synthRes.stderr.slice(-300)}`);
  return transcribeReferenceAudio({ inputPath: speechWav, reference, tmpDir, tag: 'synthetic' });
}

export async function benchmarkTranscriptionCases({ tmpDir, casesDir }) {
  if (!casesDir) throw new Error('--cases-dir <dir> is required for transcription-cases (expected <name>.wav/.mp3/.m4a/.mp4 files with sibling <name>.txt references)');
  const resolvedCasesDir = path.resolve(casesDir);
  if (!fs.existsSync(resolvedCasesDir)) throw new Error(`cases directory not found: ${resolvedCasesDir}`);
  const audioFiles = fs.readdirSync(resolvedCasesDir).filter(name => /\.(wav|mp3|m4a|mp4)$/i.test(name)).sort();
  const cases = [];
  for (const file of audioFiles) {
    const base = file.replace(/\.[^.]+$/, '');
    const refPath = path.join(resolvedCasesDir, `${base}.txt`);
    if (!fs.existsSync(refPath)) {
      cases.push({ file, skipped: true, reason: 'missing sibling reference .txt' });
      continue;
    }
    const reference = fs.readFileSync(refPath, 'utf8').trim();
    if (!reference) {
      cases.push({ file, skipped: true, reason: 'empty reference .txt' });
      continue;
    }
    try {
      const result = await transcribeReferenceAudio({ inputPath: path.join(resolvedCasesDir, file), reference, tmpDir, tag: base });
      cases.push({ file, ...result });
    } catch (err) {
      cases.push({ file, ok: false, error: String(err?.message || err) });
    }
  }
  const measured = cases.filter(c => c.wer && Number.isFinite(c.wer.wer));
  if (measured.length === 0) throw new Error(`no transcription cases measured in ${resolvedCasesDir} (expected audio files with sibling .txt references)`);
  const mean = values => Number((values.reduce((s, v) => s + v, 0) / values.length).toFixed(4));
  return {
    casesDir: resolvedCasesDir,
    caseCount: measured.length,
    meanWer: mean(measured.map(c => c.wer.wer)),
    meanCer: mean(measured.map(c => c.cer.cer).filter(Number.isFinite)),
    cases,
  };
}
