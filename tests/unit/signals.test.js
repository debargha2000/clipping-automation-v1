import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from '../../server/db.js';
import { normalizeCandidates, selectClipsHeuristicFallback } from '../../server/hermes.js';
import {
  buildMultimodalProfile,
  extractYtdlpSignals,
  parseScdetOutput,
  scoreWindowMultimodalAlignment,
} from '../../server/pipeline.js';

test('Multimodal profiler (scdet, yt-dlp heatmap, audio dynamics) anchors setup->climax->payoff and drops flat filler', () => {
  const rawScdet = [
    'frame:0    pts:0       pts_time:0',
    'lavfi.scd.mafd=0.000',
    'lavfi.scd.score=0.000',
    'frame:1    pts:1       pts_time:42.5',
    'lavfi.scd.mafd=18.420',
    'lavfi.scd.score=12.900',
  ].join('\n');
  const visual = parseScdetOutput(rawScdet);
  assert.equal(visual.length, 2);
  assert.equal(visual[1].t, 42.5);
  assert.equal(visual[1].mafd, 18.42);
  assert.equal(visual[1].sceneScore, 12.9);

  const ytSig = extractYtdlpSignals({
    heatmap: [{ start_time: 85, end_time: 100, value: 0.94 }],
    chapters: [{ start_time: 0, end_time: 120, title: 'Intro' }],
  });
  assert.equal(ytSig.heatmap.length, 1);
  assert.equal(ytSig.heatmap[0].value, 0.94);
  assert.equal(ytSig.chapters[0].title, 'Intro');

  const segs = [];
  const audioTimeline = [];
  const visualTimeline = [];
  for (let t = 0; t < 200; t += 4) {
    if (t >= 32 && t <= 48) {
      if (t === 36) segs.push({ start_sec: 32, end_sec: 39, text: 'Wait hold on watch this setup closely.' });
      if (t === 40) segs.push({ start_sec: 40.2, end_sec: 45, text: 'OH NO WAY THAT CLUTCH ACTUALLY WORKED!' });
      if (t === 44) segs.push({ start_sec: 45.2, end_sec: 50, text: 'Everyone lost their minds!' });
    } else if (t >= 140 && t <= 156) {
      if (t === 144) segs.push({ start_sec: 140, end_sec: 147.5, text: 'Honestly nobody knew the real secret until now.' });
      if (t === 148) segs.push({ start_sec: 148.4, end_sec: 155, text: 'Wait wait wait look what just happened!' });
    } else {
      segs.push({ start_sec: t, end_sec: t + 3.5, text: 'Okay yeah moving over to the next menu option now.' });
    }
  }
  for (let s = 0; s < 200; s++) {
    const isPeak1 = s >= 41 && s <= 45;
    const isPeak2 = s >= 149 && s <= 153;
    audioTimeline.push({ t: s, rms_db: isPeak1 ? -9 : isPeak2 ? -12 : -32, peak_db: isPeak1 ? -1 : -18 });
    visualTimeline.push({ t: s, mafd: isPeak1 ? 16 : isPeak2 ? 12 : 0.4, sceneScore: isPeak1 || isPeak2 ? 11 : 0.2 });
  }

  const profile = buildMultimodalProfile({
    durationSec: 200,
    segments: segs,
    audioTimeline,
    visualTimeline,
    heatmap: [{ start_sec: 148, end_sec: 155, value: 0.95 }],
    preset: 'gaming',
  });
  assert.ok(profile.hotspots.length >= 2);
  const topTwo = profile.hotspots.slice(0, 2);
  assert.ok(topTwo.some(h => Math.abs(h.peak_sec - 43) <= 4));
  assert.ok(topTwo.some(h => Math.abs(h.peak_sec - 151) <= 4));

  const peak1 = topTwo.find(h => Math.abs(h.peak_sec - 43) <= 4);
  assert.ok(peak1.start_sec <= peak1.peak_sec - 4);
  assert.ok(peak1.end_sec >= peak1.peak_sec + 3);
  assert.ok(peak1.reasons.length >= 2);

  assert.ok(scoreWindowMultimodalAlignment(profile, peak1.start_sec, peak1.end_sec).bonus > 0);
  assert.ok(scoreWindowMultimodalAlignment(profile, 70, 95).bonus < 0);

  const db = createDatabase(':memory:');
  const mem = db.prepare('SELECT * FROM hermes_memory').all();
  const dullProfile = buildMultimodalProfile({
    durationSec: 240,
    segments: [
      { start_sec: 10, end_sec: 18, text: 'Yeah so um just sitting in the lobby scrolling menus.' },
      { start_sec: 90, end_sec: 98, text: 'Nothing much happening right here either.' },
    ],
    audioTimeline: Array.from({ length: 240 }, (_, t) => ({ t, rms_db: -34, peak_db: -25 })),
    visualTimeline: Array.from({ length: 240 }, (_, t) => ({ t, mafd: 0.1, sceneScore: 0.05 })),
    preset: 'gaming',
  });
  const strictRes = normalizeCandidates({
    rawCandidates: selectClipsHeuristicFallback({
      segments: [{ start_sec: 10, end_sec: 18, text: 'Just sitting in menu.' }],
      durationSec: 240, preset: 'gaming', targetCount: 10, memory: mem,
      allowNearDuplicates: false, allowSparseBackfill: false, multimodalProfile: dullProfile,
    }),
    durationSec: 240, targetCount: 10, segments: [], memory: mem, preset: 'gaming',
    minScore: 55, allowNearDuplicates: false, multimodalProfile: dullProfile,
  });
  assert.equal(strictRes.length, 0);
  db.close();
});
