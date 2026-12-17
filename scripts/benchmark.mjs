#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { benchmarkTranscription, benchmarkTranscriptionCases } from './benchmark-tx.mjs';
import { benchmarkCalibration, benchmarkRender, benchmarkScoring, benchmarkScoringCases } from './benchmark-scoring.mjs';
import { benchmarkFraming } from './benchmark-framing.mjs';

function parseArgs(argv) {
  const args = { only: null, out: null, casesDir: null, job: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--only') args.only = String(argv[++i] || '').split(',').map(s => s.trim()).filter(Boolean);
    else if (arg === '--out') args.out = argv[++i] || null;
    else if (arg === '--cases-dir') args.casesDir = argv[++i] || null;
    else if (arg === '--job') args.job = argv[++i] || null;
    else if (arg === '--help' || arg === '-h') args.help = true;
  }
  return args;
}

const log = (...parts) => console.error(...parts);

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    log('Usage: node scripts/benchmark.mjs [--only transcription,transcription-cases,scoring,scoring-cases,calibration,render] [--cases-dir <dir>] [--job <job-id>] [--out <result.json>]');
    log('Transcription benchmark requires Windows speech synthesis; other sections run anywhere with ffmpeg.');
    log('transcription-cases measures real audio files (<name>.wav/.mp3/.m4a/.mp4) against sibling <name>.txt references in --cases-dir.');
    log('scoring-cases measures <name>.json cases with durationSec, segments, audioTimeline, visualTimeline, optional heatmap/preset/targetCount, and goldenWindows.');
    process.exit(0);
  }
  const sections = args.only?.length ? args.only : ['transcription', 'scoring', 'render'];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-benchmark-'));
  const report = { generatedAt: new Date().toISOString(), sections: {} };
  try {
    for (const section of sections) {
      try {
        if (section === 'transcription') report.sections.transcription = await benchmarkTranscription({ tmpDir });
        else if (section === 'transcription-cases') report.sections['transcription-cases'] = await benchmarkTranscriptionCases({ tmpDir, casesDir: args.casesDir });
        else if (section === 'scoring') report.sections.scoring = benchmarkScoring();
        else if (section === 'scoring-cases') report.sections['scoring-cases'] = benchmarkScoringCases({ casesDir: args.casesDir });
        else if (section === 'framing') report.sections.framing = benchmarkFraming({ casesDir: args.casesDir });
        else if (section === 'calibration') report.sections.calibration = benchmarkCalibration({ jobId: args.job });
        else if (section === 'render') report.sections.render = await benchmarkRender({ tmpDir });
        else report.sections[section] = { skipped: true, reason: `unknown benchmark section "${section}"` };
        log(`[benchmark] ${section} done`);
      } catch (err) {
        report.sections[section] = { ok: false, error: String(err?.message || err) };
        log(`[benchmark] ${section} failed: ${err?.message || err}`);
      }
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }

  if (args.out) fs.writeFileSync(path.resolve(args.out), JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
}

await main();
