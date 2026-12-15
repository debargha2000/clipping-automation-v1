import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from '../../server/db.js';
import { gridSearchWeights } from '../../server/infra/benchmark-metrics.js';
import { evaluateScoringCase } from '../../server/infra/scoring-benchmark.js';
import { buildMultimodalProfile } from '../../server/pipeline/signals/excitement.js';
import { snapPeakWindowBounds } from '../../server/pipeline/signals/speech.js';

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

// Long-clip fixture (60s >= 40s -> long-clip branch: minLen 12, maxLen 58, idealLead 8, idealTail 9)
// with a clear peak at t=30 marked by an exclamation segment. Segments carry no word timestamps, so
// word snapping is a no-op and every boundary below is hand-derivable from snapPeakWindowBounds.
function longClipSnapFixture() {
  const sortedSegs = [
    { start: 2, end: 7, text: 'Let me get this challenge started here.', words: [] },
    { start: 14, end: 19, text: 'Honestly nobody saw this coming!', words: [] },
    { start: 25, end: 28.5, text: 'and here comes the big moment right now', words: [] },
    { start: 26.8, end: 31.5, text: 'OH NO WAY THAT CLUTCH ACTUALLY WORKED!', words: [] },
    { start: 34, end: 40, text: 'and that is how the streak finally ended.', words: [] },
    { start: 41, end: 45.5, text: 'What a run that was honestly.', words: [] },
  ];
  const wps = new Array(60).fill(0);
  for (let t = 14; t <= 18; t++) wps[t] = 2;
  for (let t = 25; t <= 31; t++) wps[t] = 3;
  for (let t = 34; t <= 45; t++) wps[t] = 2;
  const audioZ = new Array(60).fill(0);
  audioZ[13] = -2; // silence right before the default snapped window start
  audioZ[24] = -2; // silence right before the lead-scaled window start
  const lexical = new Array(60).fill(0);
  for (let t = 14; t <= 18; t++) lexical[t] = 1;
  return { peakSec: 30, durationSec: 60, sortedSegs, wps, audioZ, lexical, curve: [] };
}

test('snapPeakWindowBounds default bounds stay byte-identical on a long-clip peak fixture', () => {
  // Derivation of the hardcoded expectations (peak 30, dur 60):
  // raw window = (30 - 8, 30 + 9) = (22, 39), 17s >= minLen 12 so no minLen repair.
  // Start snap candidates (seg.start in [10, 26]): seg@14 scores |22-14| - 11 (prev '.', lexical, '!') = -3
  // and beats seg@25 at |22-25| - 4.5 (prev ends sentence) = -1.5 -> start = 14 - 0.15 = 13.85.
  // End snap candidates (seg.end >= 32): seg.end 40 scores |39-40| - 7 ('.' + 'how') = -6
  // and beats seg.end 45.5 at |39-45.5| - 7 = -0.5 -> end = 40 + 0.25 = 40.25.
  // Leading-silence trim then creeps 13.85 -> 14.85 (wps[13] = 0 with audioZ[13] = -2, wps[14] = 2 stops it).
  assert.deepEqual(snapPeakWindowBounds(longClipSnapFixture()), { start_sec: 14.85, end_sec: 40.25 });
});

test('boundsScale moves lead/tail window bounds without breaking clamps', () => {
  const fixture = longClipSnapFixture();
  const defaultBounds = snapPeakWindowBounds(fixture);

  // lead 0.5 retargets the start snap from 22 to 26, flipping the winner from seg@14 to seg@25;
  // the silence trim then creeps 24.85 -> 25.85, which is strictly closer to the peak than 14.85.
  const leadScaled = snapPeakWindowBounds({ ...fixture, boundsScale: { lead: 0.5 } });
  assert.equal(leadScaled.start_sec, 25.85);
  assert.ok(Math.abs(30 - leadScaled.start_sec) < Math.abs(30 - defaultBounds.start_sec), 'lead 0.5 start should sit closer to the peak');
  assert.equal(leadScaled.end_sec, defaultBounds.end_sec, 'lead scale must not move the end');

  // tail 1.5 retargets the end snap from 39 to 43.5, flipping the winner to seg.end 45.5 (+0.25).
  const tailScaled = snapPeakWindowBounds({ ...fixture, boundsScale: { tail: 1.5 } });
  assert.equal(tailScaled.end_sec, 45.75);
  assert.ok(tailScaled.end_sec > defaultBounds.end_sec, 'tail 1.5 should extend the window end');
  assert.ok(tailScaled.end_sec <= fixture.durationSec, 'extended end stays inside the clip duration');
  assert.ok(tailScaled.end_sec - tailScaled.start_sec <= 58, 'extended window stays under maxLen');
  assert.equal(tailScaled.start_sec, defaultBounds.start_sec, 'tail scale must not move the start');

  // Identity scales must reproduce the default call exactly.
  assert.deepEqual(snapPeakWindowBounds({ ...fixture, boundsScale: {} }), defaultBounds);
  assert.deepEqual(snapPeakWindowBounds({ ...fixture, boundsScale: { lead: 1, tail: 1 } }), defaultBounds);
});

// 60s profile fixture: one warm-up segment far from the peak, one exclamation segment whose bounds
// (start 27 > 30 - 4, end 29.5 < 28 + 2) are ineligible for sentence snapping, so the hotspot window
// responds directly to the lead/tail targets. The flat -32dB baseline makes rolling z-scores exactly 0
// away from the 27-31s spike, keeping the leading-silence trim deterministic.
function profilePeakFixture() {
  const audioTimeline = Array.from({ length: 60 }, (_, t) => ({
    t,
    rms_db: t >= 27 && t <= 31 ? -8 : -32,
    peak_db: -10,
  }));
  const visualTimeline = Array.from({ length: 60 }, (_, t) => ({ t, mafd: 0.4, sceneScore: 0.2 }));
  return {
    durationSec: 60,
    preset: 'gaming',
    segments: [
      { start_sec: 5, end_sec: 11, text: 'Okay just warming up here in the lobby before we start.' },
      { start_sec: 27, end_sec: 29.5, text: 'OH NO WAY THAT CLUTCH ACTUALLY WORKED!' },
    ],
    audioTimeline,
    visualTimeline,
  };
}

test('buildMultimodalProfile hotspotBounds pulls hotspot windows toward the peak', () => {
  const fixture = profilePeakFixture();
  const defaultProfile = buildMultimodalProfile(fixture);
  const scaledProfile = buildMultimodalProfile({ ...fixture, hotspotBounds: { lead: 0.5, tail: 0.5 } });

  // Verified default: smoothed peak lands at 28 with the unscaled window (20, 37).
  const top = defaultProfile.hotspots[0];
  assert.equal(top.peak_sec, 28);
  assert.equal(top.start_sec, 20);
  assert.equal(top.end_sec, 37);

  const scaled = scaledProfile.hotspots.find(h => h.peak_sec === top.peak_sec);
  assert.ok(scaled, 'scaled run must keep the same top peak');
  assert.ok(scaled.start_sec > top.start_sec, 'lead 0.5 should move the hotspot start closer to the peak');
  assert.ok(scaled.end_sec < top.end_sec, 'tail 0.5 should pull the hotspot end closer to the peak');
});

test('evaluateScoringCase accepts hotspotBounds and keeps scale-1 output identical', () => {
  const db = createDatabase(':memory:');
  let memory;
  try {
    memory = db.prepare('SELECT * FROM hermes_memory').all();
  } finally {
    db.close();
  }
  const baseline = evaluateScoringCase(peakCase(), memory);
  const scaledIdentity = evaluateScoringCase(peakCase(), memory, { hotspotBounds: { lead: 1, tail: 1 } });
  assert.ok(scaledIdentity.hotspots >= 1, 'identity hotspotBounds should still find the injected audio peak');
  assert.ok(scaledIdentity.selection && Number.isFinite(Number(scaledIdentity.selection.f1)), 'selection metrics must be present');
  assert.deepEqual(scaledIdentity, baseline, 'hotspotBounds scale 1 must not change evaluation output');
});
