import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from '../../server/db.js';
import { createJobRecord } from '../../server/db/repos/jobs.js';
import { COUNT_LIMITS } from '../../server/db/constants.js';
import { parseBoundedInteger, parseCreateJobInput, parseMoreClipsOptions } from '../../server/http/validators.js';

function urlInput(extra = {}) {
  return {
    source_type: 'url',
    stream_url: 'https://example.com/video.mp4',
    authorized: true,
    ...extra,
  };
}

function baseDbInput(extra = {}) {
  return {
    source_type: 'url',
    stream_url: 'https://example.com/video.mp4',
    title: 'Count limits',
    preset: 'gaming',
    reframe_mode: 'blur_fit',
    ...extra,
  };
}

test('job numeric defaults are canonical and explicit zero is preserved for min_score', () => {
  const dirs = { uploadsDir: process.cwd(), jobsDir: process.cwd() };
  const omitted = parseCreateJobInput(urlInput(), dirs);
  assert.equal(omitted.target_count, COUNT_LIMITS.TARGET_COUNT_DEFAULT);
  assert.equal(omitted.target_count, 6);
  assert.equal(omitted.render_top_n, 6);
  assert.equal(omitted.min_score, 55);

  const explicit = parseCreateJobInput(urlInput({ target_count: 12, render_top_n: 100, min_score: 0 }), dirs);
  assert.equal(explicit.target_count, 12);
  assert.equal(explicit.render_top_n, 100);
  assert.equal(explicit.min_score, 0);
});

test('job numeric validation clamps finite values, rounds, rejects invalid numbers, and rejects explicit invalid counts', () => {
  const dirs = { uploadsDir: process.cwd(), jobsDir: process.cwd() };
  assert.equal(parseCreateJobInput(urlInput({ min_score: -5 }), dirs).min_score, 0);
  assert.equal(parseCreateJobInput(urlInput({ min_score: 96 }), dirs).min_score, 95);
  assert.equal(parseCreateJobInput(urlInput({ render_top_n: 201 }), dirs).render_top_n, 200);
  assert.equal(parseCreateJobInput(urlInput({ target_count: 201 }), dirs).target_count, 200);
  assert.equal(parseCreateJobInput(urlInput({ target_count: 0 }), dirs).target_count, 1);
  assert.throws(() => parseCreateJobInput(urlInput({ min_score: 'nope' }), dirs));
});

test('createJobRecord no longer converts explicit zero/falsey numeric values to defaults and honors shared clamps', () => {
  const db = createDatabase(':memory:');
  try {
    const zero = createJobRecord(db, baseDbInput({ min_score: 0, render_top_n: 0, target_count: 1 })).job;
    assert.equal(zero.min_score, 0);
    assert.equal(zero.render_top_n, 0);
    assert.equal(zero.target_count, 1);

    const large = createJobRecord(db, baseDbInput({ render_top_n: 200, target_count: 200, min_score: 95 })).job;
    assert.equal(large.render_top_n, 200);
    assert.equal(large.target_count, 200);
    assert.equal(large.min_score, 95);

    const clamped = createJobRecord(db, baseDbInput({ render_top_n: 500, min_score: -1, target_count: 500 })).job;
    assert.equal(clamped.render_top_n, COUNT_LIMITS.RENDER_TOP_N_MAX);
    assert.equal(clamped.min_score, COUNT_LIMITS.MIN_SCORE_MIN);
    assert.equal(clamped.target_count, COUNT_LIMITS.TARGET_COUNT_MAX);
  } finally {
    db.close();
  }
});

test('more-clips options preserve explicit zero min_score and clamp counts', () => {
  const parsed = parseMoreClipsOptions({ count: 500, render_top_n: 500, min_score: 0 });
  assert.equal(parsed.count, 200);
  assert.equal(parsed.renderTopN, 50);
  assert.equal(parsed.minScore, 0);

  const omitted = parseMoreClipsOptions({});
  assert.equal(omitted.count, 8);
  assert.equal(omitted.renderTopN, 0);
  assert.equal(omitted.minScore, null);
});

test('parseBoundedInteger handles omitted/null, rounding, clamping, and rejects non-finite', () => {
  assert.equal(parseBoundedInteger(undefined, { field: 'x', min: 0, max: 10, fallback: 3 }), 3);
  assert.equal(parseBoundedInteger(null, { field: 'x', min: 0, max: 10, fallback: 3 }), 3);
  assert.equal(parseBoundedInteger('', { field: 'x', min: 0, max: 10, fallback: 3 }), 3);
  assert.equal(parseBoundedInteger(4.6, { field: 'x', min: 0, max: 10, fallback: 3 }), 5);
  assert.equal(parseBoundedInteger(99, { field: 'x', min: 0, max: 10, fallback: 3 }), 10);
  assert.equal(parseBoundedInteger(-99, { field: 'x', min: 0, max: 10, fallback: 3 }), 0);
  assert.throws(() => parseBoundedInteger('nope', { field: 'x', min: 0, max: 10, fallback: 3 }));
  assert.throws(() => parseBoundedInteger(Infinity, { field: 'x', min: 0, max: 10, fallback: 3 }));
});
