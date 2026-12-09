#!/usr/bin/env node
import path from 'node:path';
import { validateScoringCases, validateTranscriptionCases } from '../server/infra/corpus-validate.js';
import { PROJECT_ROOT } from '../server/paths.js';

function parseArgs(argv) {
  const args = { transcriptionDir: null, scoringDir: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--transcription-dir') args.transcriptionDir = argv[++i] || null;
    else if (arg === '--scoring-dir') args.scoringDir = argv[++i] || null;
    else if (arg === '--help' || arg === '-h') args.help = true;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.error('Usage: node scripts/validate-corpus.mjs [--transcription-dir <dir>] [--scoring-dir <dir>]');
  console.error('Defaults: benchmarks/transcription and benchmarks/scoring under the repo root.');
  process.exit(0);
}

const transcriptionDir = path.resolve(args.transcriptionDir || path.join(PROJECT_ROOT, 'benchmarks', 'transcription'));
const scoringDir = path.resolve(args.scoringDir || path.join(PROJECT_ROOT, 'benchmarks', 'scoring'));

const transcription = await validateTranscriptionCases(transcriptionDir);
const scoring = validateScoringCases(scoringDir);
const report = { transcription, scoring };
console.log(JSON.stringify(report, null, 2));

const failed = transcription.summary.errors > 0 || scoring.summary.errors > 0
  || Boolean(transcription.error) || Boolean(scoring.error);
process.exit(failed ? 1 : 0);
