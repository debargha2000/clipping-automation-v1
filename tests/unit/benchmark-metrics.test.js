import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calibrationBuckets,
  characterErrorRate,
  evaluateWindows,
  normalizeWords,
  summarizeCalibrationRows,
  tokenizeWords,
  windowIoU,
  wordErrorRate,
  wordTimingQuality,
} from '../../server/infra/benchmark-metrics.js';

test('word normalization strips punctuation/case and tokenizes', () => {
  assert.equal(normalizeWords('Hello, WORLD!  It\'s-me...'), 'hello world it s me');
  assert.deepEqual(tokenizeWords('  One   TWO three '), ['one', 'two', 'three']);
  assert.deepEqual(tokenizeWords(''), []);
});

test('WER counts substitutions, deletions, and insertions', () => {
  const perfect = wordErrorRate('the quick brown fox', 'The quick brown fox!');
  assert.equal(perfect.wer, 0);

  const sub = wordErrorRate('the quick brown fox', 'the slow brown fox');
  assert.equal(sub.substitutions, 1);
  assert.equal(sub.wer, 0.25);

  const del = wordErrorRate('the quick brown fox jumps', 'the quick fox jumps');
  assert.equal(del.deletions, 1);

  const ins = wordErrorRate('the quick fox', 'the very quick fox');
  assert.equal(ins.insertions, 1);

  const emptyRef = wordErrorRate('', 'hello world');
  assert.equal(emptyRef.wer, null);
  assert.equal(emptyRef.insertions, 2);
});

test('CER uses character edits on normalized text', () => {
  assert.equal(characterErrorRate('hello world', 'hello world').cer, 0);
  const near = characterErrorRate('hello world', 'hello wurld');
  assert.ok(near.cer > 0 && near.cer < 0.2);
  assert.equal(characterErrorRate('', 'abc').cer, null);
});

test('word timing quality flags disorder, overlaps, and invalid spans', () => {
  const quality = wordTimingQuality([
    { start: 0, end: 0.5, word: 'a' },
    { start: 0.4, end: 0.9, word: 'b' },
    { start: 0.8, end: 0.7, word: 'c' },
    { start: 1.0, end: 1.5, word: 'd' },
  ]);
  assert.equal(quality.count, 4);
  assert.equal(quality.overlaps, 2);
  assert.equal(quality.invalid, 1);
  assert.equal(quality.outOfOrder, 0);
  assert.ok(quality.meanDurationSec > 0);
});

test('window IoU handles overlap, containment, disjoint, and alternate key names', () => {
  assert.equal(windowIoU({ start_sec: 0, end_sec: 10 }, { start_sec: 0, end_sec: 10 }), 1);
  assert.equal(windowIoU({ start_sec: 0, end_sec: 10 }, { start_sec: 5, end_sec: 15 }), 0.3333);
  assert.equal(windowIoU({ start: 0, end: 10 }, { start_sec: 20, end_sec: 30 }), 0);
});

test('window evaluation computes precision/recall/F1 and boundary errors with greedy matching', () => {
  const golden = [
    { start_sec: 32, end_sec: 50 },
    { start_sec: 140, end_sec: 155 },
    { start_sec: 300, end_sec: 320 },
  ];
  const predicted = [
    { start_sec: 33, end_sec: 51 },
    { start_sec: 141, end_sec: 154 },
    { start_sec: 33, end_sec: 51 },
  ];
  const result = evaluateWindows(golden, predicted);
  assert.equal(result.truePositives, 2);
  assert.equal(result.recall, 0.6667);
  assert.equal(result.predictedCount, 3);
  assert.ok(result.precision > 0.6 && result.precision < 0.7);
  assert.ok(result.f1 > 0.6);
  assert.equal(result.matches[0].startErrorSec >= 0, true);
  for (const match of result.matches) {
    assert.ok(match.iou >= 0.5);
    assert.ok(Number.isFinite(match.startErrorSec));
    assert.ok(Number.isFinite(match.endErrorSec));
  }
});

test('window evaluation handles empty prediction and golden sets', () => {
  const none = evaluateWindows([{ start_sec: 0, end_sec: 10 }], []);
  assert.equal(none.precision, 0);
  assert.equal(none.recall, 0);
  assert.equal(none.f1, 0);
  assert.equal(none.meanStartErrorSec, null);
});

test('summarizeCalibrationRows groups by preset and computes approval rate and ECE', () => {
  const result = summarizeCalibrationRows([
    { score: 90, label: 1, preset: 'gaming' },
    { score: 80, label: 1, preset: 'gaming' },
    { score: 30, label: 0, preset: 'podcast' },
    { score: 20, label: 0, preset: 'podcast' },
    { score: 'bad', label: 1, preset: 'gaming' },
  ]);
  assert.equal(result.samples, 4);
  assert.equal(result.approvalRate, 0.5);
  assert.equal(result.expectedCalibrationError, 0.2);
  assert.equal(result.byGroup.gaming.samples, 2);
  assert.equal(result.byGroup.gaming.approvalRate, 1);
  assert.equal(result.byGroup.podcast.approvalRate, 0);
});

test('calibration buckets summarize positive rates and ECE', () => {
  const rows = [
    { score: 95, label: 1 }, { score: 85, label: 1 }, { score: 75, label: 0 },
    { score: 55, label: 0 }, { score: 45, label: 0 }, { score: 15, label: 0 },
  ];
  const result = calibrationBuckets(rows);
  assert.equal(result.samples, 6);
  assert.equal(result.buckets.length, 6);
  assert.ok(result.expectedCalibrationError >= 0 && result.expectedCalibrationError <= 1);
  assert.equal(calibrationBuckets([]).expectedCalibrationError, null);
});
