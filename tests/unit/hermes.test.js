import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from '../../server/db.js';
import {
  applyMemoryUpdatesToDb,
  buildTranscriptPreviewForHermes,
  chunkTranscriptIntoChapters,
  computeFeedbackUpdates,
  normalizeCandidates,
  runProcess,
  scoreClipWithMemory,
  selectClipsHeuristicFallback,
  windowsTooClose,
} from '../../server/hermes.js';

test('Feedback updates Hermes memory weights, dedupes tags, and flips clip ranking', () => {
  const db = createDatabase(':memory:');
  const initialMemory = db.prepare('SELECT * FROM hermes_memory').all();

  const clipA = { id: 'a', hook: 'Long multi word explanation about something boring and slow', tags: ['tutorial_tip'] };
  const clipB = { id: 'b', hook: 'Unbelievable comeback', tags: ['clutch_play'] };

  const beforeA = scoreClipWithMemory({ baseScore: 70, tags: clipA.tags, hook: clipA.hook, memory: initialMemory });
  const beforeB = scoreClipWithMemory({ baseScore: 68, tags: clipB.tags, hook: clipB.hook, memory: initialMemory });

  const up1 = computeFeedbackUpdates({
    memory: initialMemory,
    clip: clipA,
    feedback: { decision: 'approved', views: 50000, retention_pct: 82, ctr_pct: 12, viewer_rating: 5 },
  });
  applyMemoryUpdatesToDb(db, up1);

  const midMemory = db.prepare('SELECT * FROM hermes_memory').all();
  const up2 = computeFeedbackUpdates({
    memory: midMemory,
    clip: clipB,
    feedback: { decision: 'rejected', views: 120, retention_pct: 15, ctr_pct: 1.5, viewer_rating: 1 },
  });
  applyMemoryUpdatesToDb(db, up2);

  const updatedMemory = db.prepare('SELECT * FROM hermes_memory').all();
  const afterA = scoreClipWithMemory({ baseScore: 70, tags: clipA.tags, hook: clipA.hook, memory: updatedMemory });
  const afterB = scoreClipWithMemory({ baseScore: 68, tags: clipB.tags, hook: clipB.hook, memory: updatedMemory });

  assert.ok(afterA.score > beforeA.score);
  assert.ok(afterB.score < beforeB.score);
  assert.ok(afterA.score > afterB.score);

  const deduped = computeFeedbackUpdates({
    memory: updatedMemory,
    clip: { hook: 'Short hook', tags: ['hot_take', 'hot_take'] },
    feedback: { decision: 'approved' },
  });
  assert.equal(deduped.filter(u => u.tag === 'hot_take').length, 1);
  db.close();
});

test('Heuristic fallback picks distinct clips, honors word boundaries, and respects ultra-short bounds', () => {
  const db = createDatabase(':memory:');
  const memory = db.prepare('SELECT * FROM hermes_memory').all();
  const segments = [
    { start_sec: 0.2, end_sec: 5.5, text: 'Wait for this unbelievable clutch at the very end!' },
    { start_sec: 6.0, end_sec: 11.4, text: 'Here is a pro tip to win every ranked match.' },
    { start_sec: 12.0, end_sec: 17.5, text: 'Honestly nobody expected that surprise reveal.' },
  ];
  const picks = selectClipsHeuristicFallback({ segments, durationSec: 18, preset: 'gaming', targetCount: 3, memory });
  assert.equal(picks.length, 3);
  assert.ok(new Set(picks.map(p => p.start_sec)).size >= 2);

  const tagCheck = selectClipsHeuristicFallback({
    segments: [{ start_sec: 0, end_sec: 12, text: 'Honestly the broken window theory is wild' }],
    durationSec: 30,
    preset: 'gaming',
    targetCount: 1,
    memory,
  });
  assert.ok(tagCheck[0].tags.includes('hot_take'));
  assert.ok(!tagCheck[0].tags.includes('clutch_play'));
  assert.ok(!tagCheck[0].tags.includes('laughter_spike'));
  assert.equal(windowsTooClose({ start_sec: 0, end_sec: 50 }, { start_sec: 5, end_sec: 55 }, 6), true);
  assert.equal(windowsTooClose({ start_sec: 0, end_sec: 10 }, { start_sec: 50, end_sec: 60 }, 6), false);

  const shortClips = normalizeCandidates({
    rawCandidates: [{ start_sec: 0, end_sec: 15, hook: 'Fast clip', tags: ['clutch_play'] }],
    durationSec: 2.5,
    targetCount: 3,
    segments: [],
    memory,
    preset: 'gaming',
  });
  assert.ok(shortClips.length >= 1);
  for (const sc of shortClips) {
    assert.ok(sc.end_sec <= 2.5 && sc.start_sec >= 0 && sc.end_sec > sc.start_sec);
  }
  db.close();
});

test('Chaptered unbounded discovery, excluded intervals, full-stream windowing, and runProcess', async () => {
  const longSegments = [];
  for (let i = 0; i < 600; i++) {
    longSegments.push({ start_sec: i * 14, end_sec: i * 14 + 12, text: `Segment ${i} discussing highlight moment` });
  }
  const preview = buildTranscriptPreviewForHermes(longSegments, [7500], 150);
  assert.ok(preview.length <= 150 && preview[0].start < 100 && preview[preview.length - 1].end > 7500);

  const res = await runProcess(process.execPath, ['-e', 'console.log("no_timeout_ok")']);
  assert.equal(res.code, 0);
  assert.equal(res.stdout.trim(), 'no_timeout_ok');

  const longSegs = [];
  for (let i = 0; i < 300; i++) {
    longSegs.push({ start_sec: i * 10, end_sec: i * 10 + 7, text: `Segment ${i}: huge clutch play and insane moment here!` });
  }
  const chapters = chunkTranscriptIntoChapters(longSegs, 3000, { chapterSec: 720, overlapSec: 45 });
  assert.ok(chapters.length >= 4 && chapters[0].startSec === 0 && chapters.at(-1).endSec === 3000);
  assert.ok(chapters[1].startSec < chapters[0].endSec);

  const db = createDatabase(':memory:');
  const mem = db.prepare('SELECT * FROM hermes_memory').all();
  const batch1 = normalizeCandidates({
    rawCandidates: selectClipsHeuristicFallback({ segments: longSegs, durationSec: 3000, preset: 'gaming', targetCount: 18, memory: mem }),
    durationSec: 3000, targetCount: 18, segments: longSegs, memory: mem, preset: 'gaming',
  });
  assert.equal(batch1.length, 18);
  assert.ok(batch1.every(c => c.excerpt && c.excerpt.length > 10));

  const batch2 = normalizeCandidates({
    rawCandidates: selectClipsHeuristicFallback({
      segments: longSegs, durationSec: 3000, preset: 'gaming', targetCount: 10, memory: mem, excludedIntervals: batch1, allowNearDuplicates: false,
    }),
    durationSec: 3000, targetCount: 10, segments: longSegs, memory: mem, preset: 'gaming', excludedIntervals: batch1, allowNearDuplicates: false,
  });
  assert.ok(batch2.length >= 5);
  for (const c2 of batch2) {
    for (const c1 of batch1) assert.equal(windowsTooClose(c1, c2, 6), false);
  }
  db.close();
});
