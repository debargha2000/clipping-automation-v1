#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createDatabase } from '../server/db.js';
import { gridSearchWeights } from '../server/infra/benchmark-metrics.js';
import { evaluateScoringCase } from '../server/infra/scoring-benchmark.js';
import { PRESET_SIGNAL_WEIGHTS } from '../server/pipeline/signals.js';
import { PROJECT_ROOT } from '../server/paths.js';

const CHANNELS = ['audio', 'visual', 'speech', 'heatmap'];
const IDENTITY_MULTIPLIERS = { audio: 1, visual: 1, speech: 1, heatmap: 1 };

function parseArgs(argv) {
  const args = { casesDir: null, grid: [0.5, 1, 1.5], gridGiven: false, boundaryGrid: null, out: null, top: 5 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--cases-dir') args.casesDir = argv[++i] || null;
    else if (arg === '--grid') { args.grid = String(argv[++i] || '').split(',').map(Number).filter(Number.isFinite); args.gridGiven = true; }
    else if (arg === '--boundary-grid') args.boundaryGrid = String(argv[++i] || '').split(',').map(Number).filter(Number.isFinite);
    else if (arg === '--out') args.out = argv[++i] || null;
    else if (arg === '--top') args.top = Math.max(1, Number(argv[++i]) || 5);
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (!args.casesDir) args.casesDir = arg;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.error('Usage: node scripts/tune-weights.mjs [--cases-dir <dir>] [--grid 0.5,1,1.5] [--boundary-grid 0.5,1,1.25,1.5] [--top 5] [--out <report.json>]');
  console.error('Print-only grid search over signal-channel multipliers. Never writes production weights.');
  console.error('--boundary-grid runs a second print-only search over hotspot lead/tail window-scale pairs (cross product);');
  console.error('when it is the only search requested, the channel-multiplier search is skipped.');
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

// Single shared evaluator so the channel search and the boundary search measure the same cases
// the same way: channel multipliers scale the preset weights, hotspotBounds scales the
// snapPeakWindowBounds lead/tail targets (null keeps default production window behavior).
const evaluateCaseWith = (caseEntry, multipliers, hotspotBounds = null) => {
  const preset = String(caseEntry.data.preset || 'gaming');
  const base = PRESET_SIGNAL_WEIGHTS[preset] || PRESET_SIGNAL_WEIGHTS.gaming;
  const signalWeights = {};
  for (const channel of CHANNELS) {
    signalWeights[channel] = Number(base[channel] || 0) * Number(multipliers[channel] ?? 1);
  }
  return evaluateScoringCase(caseEntry.data, memory, { signalWeights, hotspotBounds });
};

const evaluateCase = (caseEntry, multipliers) => evaluateCaseWith(caseEntry, multipliers);

const boundaryEnabled = Array.isArray(args.boundaryGrid) && args.boundaryGrid.length > 0;
// The channel search runs by default, alongside an explicit --grid, and is only skipped when
// --boundary-grid is the sole search requested.
const runChannelSearch = !boundaryEnabled || args.gridGiven;

let boundarySearch = null;
if (boundaryEnabled) {
  const boundaryResults = args.boundaryGrid.flatMap(lead =>
    args.boundaryGrid.map(tail => {
      let precisionSum = 0;
      let recallSum = 0;
      let f1Sum = 0;
      let measured = 0;
      for (const caseEntry of cases) {
        const outcome = evaluateCaseWith(caseEntry, IDENTITY_MULTIPLIERS, { lead, tail });
        const selection = outcome?.selection;
        if (!selection || !Number.isFinite(Number(selection.f1))) continue;
        precisionSum += Number(selection.precision || 0);
        recallSum += Number(selection.recall || 0);
        f1Sum += Number(selection.f1 || 0);
        measured++;
      }
      return {
        lead,
        tail,
        cases: measured,
        meanPrecision: measured ? Number((precisionSum / measured).toFixed(4)) : null,
        meanRecall: measured ? Number((recallSum / measured).toFixed(4)) : null,
        meanF1: measured ? Number((f1Sum / measured).toFixed(4)) : null,
      };
    })
  );
  boundaryResults.sort((a, b) => (b.meanF1 ?? -1) - (a.meanF1 ?? -1));
  boundarySearch = {
    grid: args.boundaryGrid,
    baseline: boundaryResults.find(r => r.lead === 1 && r.tail === 1) || null,
    results: boundaryResults,
  };
}

const channelResults = runChannelSearch ? gridSearchWeights(cases, args.grid, evaluateCase) : null;
const channelBaseline = channelResults
  ? (channelResults.find(r => CHANNELS.every(ch => r.multipliers[ch] === 1)) || null)
  : null;

const report = {
  generatedAt: new Date().toISOString(),
  casesDir,
  caseCount: cases.length,
};
if (channelResults) {
  report.grid = args.grid;
  report.searchedCombos = channelResults.length;
}
report.disclaimer = 'Print-only tuning over labeled cases. Inspect held-out results before applying any weight change manually.';
if (channelResults) {
  report.baseline = channelBaseline;
  report.top = channelResults.slice(0, Math.max(1, args.top));
}
if (boundarySearch) {
  report.boundarySearch = boundarySearch;
}

if (args.out) fs.writeFileSync(path.resolve(args.out), JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify(report, null, 2));
