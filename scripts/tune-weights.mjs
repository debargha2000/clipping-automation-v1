#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createDatabase } from '../server/db.js';
import { gridSearchWeights } from '../server/infra/benchmark-metrics.js';
import { evaluateScoringCase } from '../server/infra/scoring-benchmark.js';
import { PRESET_SIGNAL_WEIGHTS } from '../server/pipeline/signals.js';
import { PROJECT_ROOT } from '../server/paths.js';

const CHANNELS = ['audio', 'visual', 'speech', 'heatmap'];

function parseArgs(argv) {
  const args = { casesDir: null, grid: [0.5, 1, 1.5], out: null, top: 5 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--cases-dir') args.casesDir = argv[++i] || null;
    else if (arg === '--grid') args.grid = String(argv[++i] || '').split(',').map(Number).filter(Number.isFinite);
    else if (arg === '--out') args.out = argv[++i] || null;
    else if (arg === '--top') args.top = Math.max(1, Number(argv[++i]) || 5);
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (!args.casesDir) args.casesDir = arg;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.error('Usage: node scripts/tune-weights.mjs [--cases-dir <dir>] [--grid 0.5,1,1.5] [--top 5] [--out <report.json>]');
  console.error('Print-only grid search over signal-channel multipliers. Never writes production weights.');
  process.exit(0);
}

const casesDir = path.resolve(args.casesDir || path.join(PROJECT_ROOT, 'benchmarks', 'scoring'));
if (!fs.existsSync(casesDir)) {
  console.error(`cases directory not found: ${casesDir}`);
  process.exit(2);
}
const caseFiles = fs.readdirSync(casesDir).filter(name => /\.json$/i.test(name)).sort();
if (caseFiles.length === 0) {
  console.error(`no scoring cases found in ${casesDir}`);
  process.exit(2);
}

const cases = [];
for (const file of caseFiles) {
  try {
    cases.push({ file, data: JSON.parse(fs.readFileSync(path.join(casesDir, file), 'utf8')) });
  } catch (err) {
    console.error(`[tune-weights] skipping ${file}: ${err.message}`);
  }
}
if (cases.length === 0) {
  console.error('no parseable scoring cases');
  process.exit(2);
}

const db = createDatabase(':memory:');
let memory;
try {
  memory = db.prepare('SELECT * FROM hermes_memory').all();
} finally {
  db.close();
}

const evaluateCase = (caseEntry, multipliers) => {
  const preset = String(caseEntry.data.preset || 'gaming');
  const base = PRESET_SIGNAL_WEIGHTS[preset] || PRESET_SIGNAL_WEIGHTS.gaming;
  const signalWeights = {};
  for (const channel of CHANNELS) {
    signalWeights[channel] = Number(base[channel] || 0) * Number(multipliers[channel] ?? 1);
  }
  return evaluateScoringCase(caseEntry.data, memory, { signalWeights });
};

const results = gridSearchWeights(cases, args.grid, evaluateCase);
const baseline = results.find(r => CHANNELS.every(ch => r.multipliers[ch] === 1)) || null;
const report = {
  generatedAt: new Date().toISOString(),
  casesDir,
  caseCount: cases.length,
  grid: args.grid,
  searchedCombos: results.length,
  disclaimer: 'Print-only tuning over labeled cases. Inspect held-out results before applying any weight change manually.',
  baseline,
  top: results.slice(0, Math.max(1, args.top)),
};

if (args.out) fs.writeFileSync(path.resolve(args.out), JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify(report, null, 2));
