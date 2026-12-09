import fs from 'node:fs';
import path from 'node:path';
import { runProcess } from './process.js';
import { validateScoringCase } from './scoring-benchmark.js';
import { resolveBinaries } from '../paths.js';
import { tokenizeWords } from './benchmark-metrics.js';

export const AUDIO_CASE_EXTENSIONS = ['.wav', '.mp3', '.m4a', '.mp4'];

async function probeAudioDuration(filePath) {
  const { ffprobe } = resolveBinaries();
  if (!ffprobe) return { durationSec: null, error: 'ffprobe not found' };
  try {
    const res = await runProcess(ffprobe, [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', path.resolve(filePath),
    ], { timeoutMs: 15_000 });
    if (res.code !== 0) return { durationSec: null, error: (res.stderr || 'ffprobe failed').trim().slice(-200) };
    const parsed = JSON.parse(res.stdout || '{}');
    const durationSec = Number(parsed?.format?.duration);
    return { durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : null, error: Number.isFinite(durationSec) && durationSec > 0 ? null : 'invalid duration' };
  } catch (err) {
    return { durationSec: null, error: String(err?.message || err) };
  }
}

function loadManifestForDir(dir) {
  const candidates = [
    path.join(dir, 'manifest.json'),
    path.join(path.dirname(path.resolve(dir)), 'manifest.json'),
  ];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      return { manifest: JSON.parse(fs.readFileSync(candidate, 'utf8')), manifestPath: candidate };
    } catch {
      return { manifest: null, manifestPath: candidate, error: 'manifest.json is not valid JSON' };
    }
  }
  return { manifest: null, manifestPath: null };
}

function manifestEntryFor(manifest, section, file) {
  const entries = manifest?.[section]?.cases;
  if (!Array.isArray(entries)) return null;
  if (typeof entries[0] === 'string') {
    return entries.includes(file) ? { file } : null;
  }
  return entries.find(e => e?.file === file) || null;
}

function provenanceFor(entry, manifest = null) {
  if (!entry) return { source: 'unknown' };
  if (!entry.source && !entry.method && String(manifest?.kind || '').includes('synthetic')) {
    return { source: 'synthetic', language: entry.language || null, conditions: entry.conditions || [] };
  }
  if (entry.source) return { source: String(entry.source), language: entry.language || null, conditions: entry.conditions || [] };
  if (entry.method) {
    return {
      source: entry.method.startsWith('synthetic') || entry.method.includes('noise') || entry.method.includes('tempo') || entry.method.includes('lowpass') ? 'synthetic' : entry.method,
      method: entry.method,
      language: entry.language || null,
      conditions: entry.conditions || [],
    };
  }
  return { source: 'unknown', language: entry.language || null, conditions: entry.conditions || [] };
}

export async function validateTranscriptionCases(dir, { probe = probeAudioDuration } = {}) {
  const resolvedDir = path.resolve(dir);
  if (!fs.existsSync(resolvedDir)) {
    return { dir: resolvedDir, cases: [], summary: { total: 0, valid: 0, errors: 1 }, error: 'directory not found' };
  }
  const { manifest, manifestPath, error: manifestError } = loadManifestForDir(resolvedDir);
  const files = fs.readdirSync(resolvedDir)
    .filter(name => AUDIO_CASE_EXTENSIONS.some(ext => name.toLowerCase().endsWith(ext)))
    .sort();
  const cases = [];
  for (const file of files) {
    const issues = [];
    const base = file.replace(/\.[^.]+$/, '');
    const refPath = path.join(resolvedDir, `${base}.txt`);
    let referenceWords = 0;
    if (!fs.existsSync(refPath)) {
      issues.push('missing sibling reference .txt');
    } else {
      const reference = fs.readFileSync(refPath, 'utf8').trim();
      referenceWords = tokenizeWords(reference).length;
      if (referenceWords === 0) issues.push('reference .txt is empty');
    }
    const { durationSec, error } = await probe(path.join(resolvedDir, file));
    if (!durationSec) issues.push(`audio probe failed: ${error || 'unknown error'}`);
    const entry = manifestEntryFor(manifest, 'transcription', file);
    cases.push({
      file,
      ok: issues.length === 0,
      issues,
      durationSec,
      referenceWords,
      provenance: provenanceFor(entry, manifest),
    });
  }
  if (manifestError) cases.unshift({ file: path.basename(manifestPath || 'manifest.json'), ok: false, issues: [manifestError] });
  return {
    dir: resolvedDir,
    manifestPath,
    cases,
    summary: {
      total: cases.length,
      valid: cases.filter(c => c.ok).length,
      errors: cases.filter(c => !c.ok).length,
      totalDurationSec: Number(cases.reduce((s, c) => s + (c.durationSec || 0), 0).toFixed(2)),
      bySource: cases.reduce((acc, c) => {
        const source = c.provenance?.source || 'unknown';
        acc[source] = (acc[source] || 0) + 1;
        return acc;
      }, {}),
    },
  };
}

export function validateScoringCases(dir) {
  const resolvedDir = path.resolve(dir);
  if (!fs.existsSync(resolvedDir)) {
    return { dir: resolvedDir, cases: [], summary: { total: 0, valid: 0, errors: 1 }, error: 'directory not found' };
  }
  const { manifest, manifestPath, error: manifestError } = loadManifestForDir(resolvedDir);
  const files = fs.readdirSync(resolvedDir).filter(name => /\.json$/i.test(name) && name !== 'manifest.json').sort();
  const cases = files.map(file => {
    const issues = [];
    let data = null;
    try {
      data = JSON.parse(fs.readFileSync(path.join(resolvedDir, file), 'utf8'));
    } catch (err) {
      issues.push(`invalid JSON: ${err.message}`);
    }
    let validated = null;
    if (data) {
      try {
        validated = validateScoringCase(data);
      } catch (err) {
        issues.push(err.message);
      }
    }
    if (validated) {
      for (const win of validated.goldenWindows) {
        const start = Number(win.start_sec ?? win.start);
        const end = Number(win.end_sec ?? win.end);
        if (end > validated.durationSec + 0.25) issues.push(`golden window ends after duration ([${start}, ${end}] vs ${validated.durationSec}s)`);
      }
      const sorted = [...validated.segments].sort((a, b) => Number(a.start_sec ?? a.start ?? 0) - Number(b.start_sec ?? b.start ?? 0));
      const unsorted = validated.segments.some((seg, idx) => seg !== sorted[idx]);
      if (unsorted) issues.push('segments are not sorted by start_sec (warning only)');
    }
    const entry = manifestEntryFor(manifest, 'scoring', file);
    return {
      file,
      ok: issues.length === 0,
      issues,
      durationSec: validated?.durationSec || null,
      preset: validated?.preset || null,
      goldenWindows: validated?.goldenWindows?.length || 0,
      provenance: provenanceFor(entry, manifest),
    };
  });
  if (manifestError) cases.unshift({ file: path.basename(manifestPath || 'manifest.json'), ok: false, issues: [manifestError] });
  return {
    dir: resolvedDir,
    manifestPath,
    cases,
    summary: {
      total: cases.length,
      valid: cases.filter(c => c.ok).length,
      errors: cases.filter(c => !c.ok).length,
      bySource: cases.reduce((acc, c) => {
        const source = c.provenance?.source || 'unknown';
        acc[source] = (acc[source] || 0) + 1;
        return acc;
      }, {}),
    },
  };
}
