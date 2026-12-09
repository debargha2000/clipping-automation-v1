import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { compareScoringModels } from '../server/hermes/calibration.js';
import { createDatabase } from '../server/db.js';
import { summarizeCalibrationRows } from '../server/infra/benchmark-metrics.js';
import { runProcess } from '../server/infra/process.js';
import { evaluateScoringCase } from '../server/infra/scoring-benchmark.js';
import { getDataDirs, resolveBinaries } from '../server/paths.js';
import { renderSingleClip } from '../server/pipeline/media.js';
import { verifyRenderedOutput } from '../server/pipeline/rendered-output-check.js';
import { buildAssContent } from '../server/subtitles.js';

const GOLDEN_WINDOWS = [
  { start_sec: 32, end_sec: 50.2 },
  { start_sec: 140, end_sec: 155 },
];

export function benchmarkScoring() {
  const segments = [];
  const audioTimeline = [];
  const visualTimeline = [];
  for (let t = 0; t < 200; t += 4) {
    if (t >= 32 && t <= 48) {
      if (t === 32) segments.push({ start_sec: 32, end_sec: 39, text: 'Wait hold on watch this setup closely.' });
      if (t === 40) segments.push({ start_sec: 40.2, end_sec: 45, text: 'OH NO WAY THAT CLUTCH ACTUALLY WORKED!' });
      if (t === 44) segments.push({ start_sec: 45.2, end_sec: 50, text: 'Everyone lost their minds!' });
    } else if (t >= 140 && t <= 156) {
      if (t === 140) segments.push({ start_sec: 140, end_sec: 147.5, text: 'Honestly nobody knew the real secret until now.' });
      if (t === 148) segments.push({ start_sec: 148.4, end_sec: 155, text: 'Wait wait wait look what just happened!' });
    } else {
      segments.push({ start_sec: t, end_sec: t + 3.5, text: 'Okay yeah moving over to the next menu option now.' });
    }
  }
  for (let s = 0; s < 200; s++) {
    const isPeak1 = s >= 41 && s <= 45;
    const isPeak2 = s >= 149 && s <= 153;
    audioTimeline.push({ t: s, rms_db: isPeak1 ? -9 : isPeak2 ? -12 : -32, peak_db: isPeak1 ? -1 : -18 });
    visualTimeline.push({ t: s, mafd: isPeak1 ? 16 : isPeak2 ? 12 : 0.4, sceneScore: isPeak1 || isPeak2 ? 11 : 0.2 });
  }

  const db = createDatabase(':memory:');
  let memory;
  try {
    memory = db.prepare('SELECT * FROM hermes_memory').all();
  } finally {
    db.close();
  }
  return evaluateScoringCase({
    durationSec: 200,
    preset: 'gaming',
    targetCount: 4,
    segments,
    audioTimeline,
    visualTimeline,
    heatmap: [{ start_sec: 148, end_sec: 155, value: 0.95 }],
    goldenWindows: GOLDEN_WINDOWS,
    audioPeaks: [43, 151],
  }, memory);
}

export function benchmarkScoringCases({ casesDir }) {
  if (!casesDir) throw new Error('--cases-dir <dir> is required for scoring-cases (expected <name>.json case files)');
  const resolvedCasesDir = path.resolve(casesDir);
  if (!fs.existsSync(resolvedCasesDir)) throw new Error(`cases directory not found: ${resolvedCasesDir}`);
  const caseFiles = fs.readdirSync(resolvedCasesDir).filter(name => /\.json$/i.test(name)).sort();
  if (caseFiles.length === 0) throw new Error(`no scoring cases found in ${resolvedCasesDir} (expected <name>.json files)`);

  const db = createDatabase(':memory:');
  let memory;
  try {
    memory = db.prepare('SELECT * FROM hermes_memory').all();
  } finally {
    db.close();
  }

  const cases = [];
  for (const file of caseFiles) {
    try {
      const caseData = JSON.parse(fs.readFileSync(path.join(resolvedCasesDir, file), 'utf8'));
      cases.push({ file, ...evaluateScoringCase(caseData, memory) });
    } catch (err) {
      cases.push({ file, ok: false, error: String(err?.message || err) });
    }
  }
  const measured = cases.filter(c => c.selection);
  if (measured.length === 0) throw new Error(`no scoring cases measured in ${resolvedCasesDir}`);
  const mean = values => Number((values.reduce((s, v) => s + v, 0) / values.length).toFixed(4));
  return {
    casesDir: resolvedCasesDir,
    caseCount: measured.length,
    meanPrecision: mean(measured.map(c => c.selection.precision)),
    meanRecall: mean(measured.map(c => c.selection.recall)),
    meanF1: mean(measured.map(c => c.selection.f1)),
    cases,
  };
}

export async function benchmarkRender({ tmpDir }) {
  const { ffmpeg } = resolveBinaries();
  if (!ffmpeg) throw new Error('ffmpeg binary not found');
  const srcPath = path.join(tmpDir, 'bench-source.mp4');
  const genRes = await runProcess(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:d=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ar', '44100', srcPath,
  ]);
  if (genRes.code !== 0) throw new Error(`source generation failed: ${genRes.stderr.slice(-300)}`);

  const assPath = path.join(tmpDir, 'bench.ass');
  fs.writeFileSync(assPath, buildAssContent({
    cues: [{
      start: 0,
      end: 4,
      text: 'Benchmark speech',
      words: [{ word: 'Benchmark', durCs: 200 }, { word: 'speech', durCs: 200 }],
    }],
    hook: 'Benchmark clip',
    clipDuration: 4,
    subtitleStyle: 'karaoke',
    showHookBanner: true,
  }), 'utf8');

  const outPath = path.join(tmpDir, 'bench-out.mp4');
  const startedAt = Date.now();
  const rendered = await renderSingleClip({
    sourcePath: srcPath,
    clip: { id: 'benchmark-clip', start_sec: 1, end_sec: 5, duration_sec: 4 },
    outputPath: outPath,
    subtitlePath: assPath,
    videoWidth: 1280,
    videoHeight: 720,
    reframeMode: 'blur_fit',
  });
  const wallSec = (Date.now() - startedAt) / 1000;
  const verification = rendered?.verification || await verifyRenderedOutput(outPath, { expectedDurationSec: 4 });
  return {
    wallSec: Number(wallSec.toFixed(2)),
    realtimeFactor: Number((4 / Math.max(wallSec, 0.01)).toFixed(3)),
    width: verification.meta.width,
    height: verification.meta.height,
    durationSec: verification.meta.durationSec,
    hasAudio: verification.meta.hasAudio,
    syncChecked: verification.syncChecked,
    loudnessI: verification.quality?.loudness?.integratedLufs ?? null,
    silenceRatio: verification.quality?.silenceRatio ?? null,
    blackRatio: verification.quality?.blackRatio ?? null,
    qualityWarnings: verification.quality?.warnings || [],
  };
}

export function benchmarkCalibration({ jobId = null } = {}) {
  const { dbPath } = getDataDirs();
  if (!fs.existsSync(dbPath)) {
    return { skipped: true, reason: `database not found at ${dbPath}` };
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let rows;
  let jobComparison = null;
  try {
    rows = db.prepare(`
      SELECT c.score AS score, j.preset AS preset, f.decision AS decision
      FROM clips c
      JOIN jobs j ON j.id = c.job_id
      JOIN feedback f ON f.id = (
        SELECT f2.id FROM feedback f2
        WHERE f2.clip_id = c.id AND f2.decision IN ('approved', 'rejected')
        ORDER BY f2.created_at DESC
        LIMIT 1
      )
    `).all();

    if (jobId) {
      const job = db.prepare('SELECT id, duration_sec FROM jobs WHERE id = ?').get(jobId);
      if (!job) {
        jobComparison = { ok: false, jobId, error: 'job not found' };
      } else {
        const clipRows = db.prepare(`
          SELECT id, start_sec, end_sec, score, base_score, hook, tags_json, status
          FROM clips WHERE job_id = ? ORDER BY score DESC
        `).all(jobId);
        if (clipRows.length === 0) {
          jobComparison = { ok: false, jobId, error: 'job has no clips' };
        } else {
          const memory = db.prepare('SELECT * FROM hermes_memory').all();
          const clips = clipRows.map(c => ({
            ...c,
            tags: (() => { try { return JSON.parse(c.tags_json || '[]'); } catch { return []; } })(),
          }));
          const comparison = compareScoringModels({ clips, durationSec: Number(job.duration_sec || 0), memory });
          jobComparison = {
            ok: true,
            jobId,
            clips: comparison.rows.length,
            durationSec: Number(job.duration_sec || 0),
            current: comparison.current,
            calibrated: comparison.calibrated,
          };
        }
      }
    }
  } finally {
    db.close();
  }
  if (rows.length === 0 && !jobComparison) {
    return { skipped: true, reason: 'no clips with approved/rejected feedback yet', samples: 0 };
  }
  const labeled = rows.map(r => ({ score: Number(r.score), label: r.decision === 'approved' ? 1 : 0, preset: r.preset || null }));
  const summary = labeled.length > 0
    ? summarizeCalibrationRows(labeled, { groupKey: 'preset' })
    : { samples: 0, approvalRate: null, expectedCalibrationError: null, buckets: [], byGroup: {} };
  return jobComparison ? { ...summary, jobComparison } : summary;
}
