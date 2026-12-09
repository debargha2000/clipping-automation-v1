import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateScoringCases, validateTranscriptionCases } from '../../server/infra/corpus-validate.js';
import { runProcess } from '../../server/infra/process.js';
import { resolveBinaries } from '../../server/paths.js';
import { collectReadyFiles, createWatchState, scanWatchEntries } from '../../server/infra/watch-folder.js';

async function writeToneWav(filePath, seconds = 1) {
  const { ffmpeg } = resolveBinaries();
  assert.ok(ffmpeg, 'ffmpeg required for corpus fixtures');
  const res = await runProcess(ffmpeg, [
    '-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-c:a', 'pcm_s16le', '-ar', '16000', filePath,
  ]);
  assert.equal(res.code, 0, res.stderr.slice(-300));
}

test('transcription corpus validation accepts valid case with manifest provenance', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-corpus-valid-'));
  try {
    const dir = path.join(tmpRoot, 'transcription');
    fs.mkdirSync(dir, { recursive: true });
    await writeToneWav(path.join(dir, 'human-es-01.wav'));
    fs.writeFileSync(path.join(dir, 'human-es-01.txt'), 'hola mundo esta es una prueba\n', 'utf8');
    fs.writeFileSync(path.join(tmpRoot, 'manifest.json'), JSON.stringify({
      version: 1,
      transcription: {
        cases: [{ file: 'human-es-01.wav', source: 'human', language: 'es', conditions: ['noisy', 'accented'] }],
      },
    }));

    const report = await validateTranscriptionCases(dir);
    assert.equal(report.summary.total, 1);
    assert.equal(report.summary.valid, 1);
    assert.equal(report.summary.errors, 0);
    assert.ok(report.summary.totalDurationSec > 0);
    assert.equal(report.cases[0].provenance.source, 'human');
    assert.equal(report.cases[0].provenance.language, 'es');
    assert.deepEqual(report.cases[0].provenance.conditions, ['noisy', 'accented']);
    assert.equal(report.cases[0].referenceWords, 6);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('transcription corpus validation flags missing/empty references and corrupt audio', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-corpus-invalid-'));
  try {
    const dir = path.join(tmpRoot, 'transcription');
    fs.mkdirSync(dir, { recursive: true });
    await writeToneWav(path.join(dir, 'no-ref.wav'));
    await writeToneWav(path.join(dir, 'empty-ref.wav'));
    fs.writeFileSync(path.join(dir, 'empty-ref.txt'), '   \n', 'utf8');
    fs.writeFileSync(path.join(dir, 'corrupt.wav'), 'not audio at all');
    fs.writeFileSync(path.join(dir, 'corrupt.txt'), 'some reference words here\n', 'utf8');

    const report = await validateTranscriptionCases(dir);
    assert.equal(report.summary.total, 3);
    assert.equal(report.summary.valid, 0);
    assert.equal(report.summary.errors, 3);
    const byFile = Object.fromEntries(report.cases.map(c => [c.file, c.issues.join('; ')]));
    assert.match(byFile['no-ref.wav'], /missing sibling reference/);
    assert.match(byFile['empty-ref.wav'], /empty/);
    assert.match(byFile['corrupt.wav'], /audio probe failed/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('scoring corpus validation accepts valid case and flags out-of-bounds golden windows', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-corpus-scoring-'));
  try {
    const dir = path.join(tmpRoot, 'scoring');
    fs.mkdirSync(dir, { recursive: true });
    const valid = {
      durationSec: 60,
      preset: 'gaming',
      segments: [
        { start_sec: 2, end_sec: 8, text: 'Calm intro words here.' },
        { start_sec: 20, end_sec: 28, text: 'Huge clutch moment right here now!' },
      ],
      audioTimeline: [{ t: 24, rms_db: -8, peak_db: -1 }],
      visualTimeline: [{ t: 24, mafd: 12, sceneScore: 10 }],
      goldenWindows: [{ start_sec: 18, end_sec: 30 }],
    };
    fs.writeFileSync(path.join(dir, 'valid.json'), JSON.stringify(valid));
    fs.writeFileSync(path.join(dir, 'oob.json'), JSON.stringify({
      ...valid,
      goldenWindows: [{ start_sec: 50, end_sec: 90 }],
    }));
    fs.writeFileSync(path.join(dir, 'broken.json'), '{not json');

    const report = validateScoringCases(dir);
    assert.equal(report.summary.total, 3);
    assert.equal(report.summary.valid, 1);
    assert.equal(report.summary.errors, 2);
    const byFile = Object.fromEntries(report.cases.map(c => [c.file, c.issues.join('; ')]));
    assert.match(byFile['oob.json'], /ends after duration/);
    assert.match(byFile['broken.json'], /invalid JSON/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('watch folder scan filters extensions and stability requires repeated identical snapshots', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-watch-'));
  try {
    const dir = path.join(tmpRoot, 'watch');
    fs.mkdirSync(path.join(dir, 'processed'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.mp4'), 'aaaa');
    fs.writeFileSync(path.join(dir, 'b.MP4'), 'bb');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'ignore me');
    fs.writeFileSync(path.join(dir, '.hidden.mp4'), 'hidden');
    fs.writeFileSync(path.join(dir, 'processed', 'old.mp4'), 'old');

    const entries = scanWatchEntries(dir);
    assert.deepEqual(entries.map(e => e.name), ['a.mp4', 'b.MP4']);

    const now = Date.now();
    let state = createWatchState();
    const first = collectReadyFiles(state, entries, { now, minAgeMs: 0, requiredScans: 2 });
    assert.equal(first.ready.length, 0);
    state = first.state;
    const second = collectReadyFiles(state, entries, { now: now + 100, minAgeMs: 0, requiredScans: 2 });
    assert.equal(second.ready.length, 2);

    // Growing file resets stability.
    fs.appendFileSync(path.join(dir, 'a.mp4'), 'growing');
    const grownEntries = scanWatchEntries(dir);
    const afterGrow = collectReadyFiles(second.state, grownEntries, { now: now + 200, minAgeMs: 0, requiredScans: 2 });
    assert.deepEqual(afterGrow.ready.map(e => e.name), ['b.MP4']);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
