import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { appendClips, createDatabase, createJobRecord } from '../../server/db.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function runBenchmark(args, envExtra = {}) {
  const res = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'benchmark.mjs'), ...args], {
    encoding: 'utf8',
    cwd: repoRoot,
    timeout: 60_000,
    env: { ...process.env, ...envExtra },
  });
  assert.equal(res.status, 0, `benchmark ${args.join(' ')} failed: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

test('benchmark CLI reports a structured error for a missing transcription cases directory', () => {
  const missing = path.join(os.tmpdir(), `clipsmith-benchmark-missing-${Date.now()}`);
  const report = runBenchmark(['--only', 'transcription-cases', '--cases-dir', missing]);
  assert.equal(report.sections['transcription-cases'].ok, false);
  assert.match(report.sections['transcription-cases'].error, /cases directory not found/);
});

test('benchmark CLI measures a valid scoring case and aggregates precision/recall', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-benchmark-scoring-'));
  try {
    const audioTimeline = Array.from({ length: 60 }, (_, t) => ({
      t,
      rms_db: t >= 22 && t <= 28 ? -8 : -32,
      peak_db: t >= 22 && t <= 28 ? -1 : -20,
    }));
    const visualTimeline = Array.from({ length: 60 }, (_, t) => ({
      t,
      mafd: t >= 22 && t <= 28 ? 15 : 0.4,
      sceneScore: t >= 22 && t <= 28 ? 11 : 0.2,
    }));
    const caseData = {
      durationSec: 60,
      preset: 'gaming',
      targetCount: 1,
      segments: [
        { start_sec: 2, end_sec: 8, text: 'Just scrolling through menus and talking about the lobby.' },
        { start_sec: 18, end_sec: 24, text: 'Wait hold on watch this setup closely now.' },
        { start_sec: 24.5, end_sec: 29, text: 'OH NO WAY THAT CLUTCH ACTUALLY WORKED!' },
        { start_sec: 29.5, end_sec: 34, text: 'Everyone lost their minds at that play!' },
        { start_sec: 44, end_sec: 50, text: 'Anyway back to the quiet menu browsing.' },
      ],
      audioTimeline,
      visualTimeline,
      goldenWindows: [{ start_sec: 18, end_sec: 34 }],
    };
    fs.writeFileSync(path.join(tmpRoot, 'peak.json'), JSON.stringify(caseData));
    fs.writeFileSync(path.join(tmpRoot, 'broken.json'), JSON.stringify({ durationSec: -1 }));

    const report = runBenchmark(['--only', 'scoring-cases', '--cases-dir', tmpRoot]);
    const section = report.sections['scoring-cases'];
    assert.equal(section.caseCount, 1);
    assert.equal(section.cases.length, 2);
    const broken = section.cases.find(c => c.file === 'broken.json');
    assert.equal(broken.ok, false);
    assert.match(broken.error, /durationSec/);
    assert.ok(Number.isFinite(section.meanPrecision));
    assert.ok(Number.isFinite(section.meanRecall));
    assert.ok(Number.isFinite(section.meanF1));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('benchmark CLI calibration section measures score vs latest review labels from the data DB', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-benchmark-calibration-'));
  const dbPath = path.join(tmpRoot, 'clipsmith.db');
  const db = createDatabase(dbPath);
  let seededJobId = null;
  try {
    const bundle = createJobRecord(db, {
      source_type: 'url', stream_url: 'https://example.com/demo.mp4',
      title: 'Calibration seed', preset: 'gaming', reframe_mode: 'blur_fit', target_count: 1,
    });
    seededJobId = bundle.job.id;
    const clips = appendClips(db, bundle.job.id, [
      { hook: 'High approved', caption: 'c', rationale: 'r', tags: ['clutch_play'], score: 90, base_score: 90, duration_sec: 10, start_sec: 0, end_sec: 10, start_label: '0:00', end_label: '0:10', thumbnail_concept: '' },
      { hook: 'Mid approved', caption: 'c', rationale: 'r', tags: ['clutch_play'], score: 80, base_score: 80, duration_sec: 10, start_sec: 20, end_sec: 30, start_label: '0:20', end_label: '0:30', thumbnail_concept: '' },
      { hook: 'Low rejected', caption: 'c', rationale: 'r', tags: ['clutch_play'], score: 30, base_score: 30, duration_sec: 10, start_sec: 40, end_sec: 50, start_label: '0:40', end_label: '0:50', thumbnail_concept: '' },
      { hook: 'Lower rejected', caption: 'c', rationale: 'r', tags: ['clutch_play'], score: 20, base_score: 20, duration_sec: 10, start_sec: 60, end_sec: 70, start_label: '1:00', end_label: '1:10', thumbnail_concept: '' },
    ], 1);
    const insertFeedback = db.prepare(`
      INSERT INTO feedback (id, clip_id, job_id, decision, tags_snapshot_json, hook_words, created_at)
      VALUES (?, ?, ?, ?, '[]', 2, ?)
    `);
    const decisions = ['approved', 'approved', 'rejected', 'rejected'];
    clips.forEach((clip, i) => {
      insertFeedback.run(crypto.randomUUID(), clip.id, bundle.job.id, decisions[i], new Date(Date.now() + i).toISOString());
    });
  } finally {
    db.close();
  }
  try {
    const report = runBenchmark(['--only', 'calibration'], { CLIPSMITH_DATA_DIR: tmpRoot });
    const section = report.sections.calibration;
    assert.equal(section.samples, 4);
    assert.equal(section.approvalRate, 0.5);
    assert.equal(section.expectedCalibrationError, 0.2);
    assert.equal(section.byGroup.gaming.samples, 4);
    assert.equal(section.byGroup.gaming.approvalRate, 0.5);

    const withJob = runBenchmark(['--only', 'calibration', '--job', seededJobId], { CLIPSMITH_DATA_DIR: tmpRoot });
    const comparison = withJob.sections.calibration.jobComparison;
    assert.equal(comparison.ok, true);
    assert.equal(comparison.jobId, seededJobId);
    assert.equal(comparison.clips, 4);
    assert.ok(comparison.current.spread > 0);
    assert.ok(comparison.current.max > comparison.current.min);
    assert.ok(Number.isFinite(comparison.calibrated.spread));

    const missingJob = runBenchmark(['--only', 'calibration', '--job', '00000000-0000-0000-0000-000000000000'], { CLIPSMITH_DATA_DIR: tmpRoot });
    assert.equal(missingJob.sections.calibration.jobComparison.ok, false);
    assert.match(missingJob.sections.calibration.jobComparison.error, /job not found/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('benchmark CLI reports a structured error when no cases are measurable', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-benchmark-empty-'));
  try {
    fs.writeFileSync(path.join(tmpRoot, 'orphan.wav'), 'not audio');
    const report = runBenchmark(['--only', 'transcription-cases', '--cases-dir', tmpRoot]);
    assert.equal(report.sections['transcription-cases'].ok, false);
    assert.match(report.sections['transcription-cases'].error, /no transcription cases measured/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
