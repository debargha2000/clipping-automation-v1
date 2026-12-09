import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from '../../server/db.js';
import { gridSearchWeights } from '../../server/infra/benchmark-metrics.js';
import { evaluateScoringCase } from '../../server/infra/scoring-benchmark.js';

test('grid search ranks the best multiplier combination first', () => {
  const cases = [{ id: 'a' }, { id: 'b' }];
  const results = gridSearchWeights(cases, [0.5, 1, 2], (caseData, multipliers) => {
    const perfect = multipliers.audio === 2 && multipliers.visual === 0.5 && multipliers.speech === 1 && multipliers.heatmap === 1;
    return {
      selection: {
        precision: perfect ? 1 : 0.5,
        recall: perfect ? 1 : 0.5,
        f1: perfect ? 1 : 0.4,
      },
    };
  });
  assert.equal(results.length, 81);
  assert.equal(results[0].meanF1, 1);
  assert.deepEqual(results[0].multipliers, { audio: 2, visual: 0.5, speech: 1, heatmap: 1 });
  assert.equal(results[0].cases, 2);
});

test('grid search rejects empty grids and missing evaluator', () => {
  assert.throws(() => gridSearchWeights([], [], () => ({ selection: { f1: 0 } })));
  assert.throws(() => gridSearchWeights([], [1], null));
});

function peakCase() {
  const audioTimeline = Array.from({ length: 60 }, (_, t) => ({
    t,
    rms_db: t >= 22 && t <= 28 ? -8 : -32,
    peak_db: -10,
  }));
  const visualTimeline = Array.from({ length: 60 }, (_, t) => ({ t, mafd: 0.4, sceneScore: 0.2 }));
  return {
    durationSec: 60,
    preset: 'gaming',
    targetCount: 1,
    segments: [
      { start_sec: 2, end_sec: 8, text: 'Just scrolling through menus and talking about the lobby.' },
      { start_sec: 18, end_sec: 24, text: 'Wait hold on watch this setup closely now.' },
      { start_sec: 24.5, end_sec: 29, text: 'OH NO WAY THAT CLUTCH ACTUALLY WORKED!' },
      { start_sec: 44, end_sec: 50, text: 'Anyway back to the quiet menu browsing.' },
    ],
    audioTimeline,
    visualTimeline,
    goldenWindows: [{ start_sec: 18, end_sec: 34 }],
  };
}

test('signal weight overrides flow through scoring evaluation', () => {
  const db = createDatabase(':memory:');
  let memory;
  try {
    memory = db.prepare('SELECT * FROM hermes_memory').all();
  } finally {
    db.close();
  }
  const baseline = evaluateScoringCase(peakCase(), memory);
  assert.ok(baseline.hotspots >= 1, 'default weights should find the injected audio peak');

  const zeroed = evaluateScoringCase(peakCase(), memory, {
    signalWeights: { audio: 0, onset: 0, visual: 0, speech: 0, lexical: 0, heatmap: 0 },
  });
  assert.equal(zeroed.hotspots, 0, 'all-zero signal weights should produce no hotspots on a long-enough case');
});
