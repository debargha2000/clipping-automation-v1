import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase, createJobRecord, getClipById, replaceClips } from '../../server/db.js';
import { updateClipRenderState } from '../../server/db/repos/clips.js';
import { computeFileSha256 } from '../../server/infra/fs-cache.js';
import { runProcess } from '../../server/infra/process.js';
import { resolveBinaries } from '../../server/paths.js';
import {
  RENDERED_OUTPUT_HEIGHT,
  RENDERED_OUTPUT_WIDTH,
  buildRenderCheckReport,
  evaluateMediaQuality,
  evaluateRenderedOutputMetadata,
  isReusableRenderedOutput,
  parseBlackSegments,
  parseLoudnessStats,
  parseSilenceSegments,
  verifyRenderedOutput,
} from '../../server/pipeline/rendered-output-check.js';

const validMeta = {
  durationSec: 12,
  width: RENDERED_OUTPUT_WIDTH,
  height: RENDERED_OUTPUT_HEIGHT,
  hasAudio: true,
};

test('rendered output metadata check accepts valid 1080x1920 audio output', () => {
  const result = evaluateRenderedOutputMetadata(validMeta, { expectedDurationSec: 12 });
  assert.equal(result.ok, true);
  assert.deepEqual(result.failures, []);
});

test('rendered output metadata check rejects wrong size, missing audio, invalid duration, and duration mismatch', () => {
  const wrongSize = evaluateRenderedOutputMetadata({ ...validMeta, width: 720, height: 1280 });
  assert.equal(wrongSize.ok, false);
  assert.match(wrongSize.failures.join('; '), /resolution/);

  const noAudio = evaluateRenderedOutputMetadata({ ...validMeta, hasAudio: false });
  assert.equal(noAudio.ok, false);
  assert.match(noAudio.failures.join('; '), /audio/);

  const invalidDuration = evaluateRenderedOutputMetadata({ ...validMeta, durationSec: 0 });
  assert.equal(invalidDuration.ok, false);
  assert.match(invalidDuration.failures.join('; '), /duration/);

  const mismatch = evaluateRenderedOutputMetadata(validMeta, { expectedDurationSec: 20 });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.failures.join('; '), /differs from expected/);
});

test('render check report captures verified dimensions, duration, checksum, and bytes', () => {
  const report = buildRenderCheckReport(
    { meta: validMeta, expectedDurationSec: 12, syncChecked: true, bytes: 12345 },
    { checksum: 'sha256:abc123', bytes: 12345, verifiedAt: '2026-01-01T00:00:00.000Z' },
  );
  assert.deepEqual(report, {
    verifiedAt: '2026-01-01T00:00:00.000Z',
    width: RENDERED_OUTPUT_WIDTH,
    height: RENDERED_OUTPUT_HEIGHT,
    durationSec: 12,
    expectedDurationSec: 12,
    hasAudio: true,
    syncChecked: true,
    checksum: 'sha256:abc123',
    bytes: 12345,
    loudnessI: null,
    loudnessTp: null,
    loudnessLra: null,
    silenceSec: null,
    silenceRatio: null,
    blackSec: null,
    blackRatio: null,
    qualityWarnings: [],
  });
});

test('render check and checksum persist on rendered clips and clear when output is cleared', () => {
  const db = createDatabase(':memory:');
  try {
    const bundle = createJobRecord(db, {
      source_type: 'file', stream_url: 'file://demo.mp4', source_path: 'C:\\tmp\\demo.mp4',
      title: 'QA', preset: 'gaming', reframe_mode: 'blur_fit', target_count: 1,
    });
    const [clip] = replaceClips(db, bundle.job.id, [{
      hook: 'QA clip', caption: 'c', rationale: 'r', tags: ['clutch_play'],
      score: 80, duration_sec: 10, start_sec: 0, end_sec: 10,
      start_label: '0:00', end_label: '0:10', thumbnail_concept: '',
      render_status: 'not_rendered', render_path: null,
    }], { archiveOrphans: false });

    const check = {
      verifiedAt: '2026-01-01T00:00:00.000Z',
      width: RENDERED_OUTPUT_WIDTH, height: RENDERED_OUTPUT_HEIGHT,
      durationSec: 10, expectedDurationSec: 10, hasAudio: true,
      syncChecked: true, checksum: 'sha256:def456', bytes: 999,
    };
    updateClipRenderState(db, clip.id, {
      render_status: 'rendered', render_path: 'C:\\tmp\\out.mp4', render_url: '/media/out.mp4',
      error_message: null, render_check: check, render_checksum: 'sha256:def456',
    });
    const rendered = getClipById(db, clip.id);
    assert.equal(rendered.render_status, 'rendered');
    assert.deepEqual(rendered.render_check, check);
    assert.equal(rendered.render_checksum, 'sha256:def456');

    updateClipRenderState(db, clip.id, { render_status: 'not_rendered', render_path: null, render_url: null, error_message: null });
    const cleared = getClipById(db, clip.id);
    assert.equal(cleared.render_check, null);
    assert.equal(cleared.render_checksum, null);
  } finally {
    db.close();
  }
});

test('loudness, silence, and black segment parsers extract FFmpeg reports', () => {
  const loudText = 'stats\n{\n"input_i" : "-16.2",\n"input_tp" : "-1.4",\n"input_lra" : "7.0",\n"input_thresh" : "-27.0",\n"target_offset" : "0.2"\n}\n';
  assert.deepEqual(parseLoudnessStats(loudText), {
    integratedLufs: -16.2, truePeakDb: -1.4, lra: 7, threshold: -27, targetOffset: 0.2,
  });
  assert.equal(parseLoudnessStats('no stats'), null);

  const silenceText = '[silencedetect] silence_start: 0 | silence_end: 1.5 | silence_duration: 1.5\n[silencedetect] silence_start: 3 | silence_end: 5 | silence_duration: 2\n';
  assert.deepEqual(parseSilenceSegments(silenceText), [
    { start: 0, end: 1.5, duration: 1.5 },
    { start: 3, end: 5, duration: 2 },
  ]);

  const blackText = '[blackdetect] black_start:1 black_end:3 black_duration:2\n';
  assert.deepEqual(parseBlackSegments(blackText), [{ start: 1, end: 3, duration: 2 }]);
});

test('media quality evaluation fails only dominant silence/black and warns on loudness deviation', () => {
  const loud = evaluateMediaQuality({
    durationSec: 10,
    loudness: { integratedLufs: -40, truePeakDb: -0.5, lra: 5 },
    silenceSec: 1,
    blackSec: 1,
  });
  assert.equal(loud.ok, true);
  assert.match(loud.warnings.join('; '), /integrated loudness/);
  assert.match(loud.warnings.join('; '), /true peak/);

  const silentBlack = evaluateMediaQuality({ durationSec: 10, loudness: null, silenceSec: 8, blackSec: 9 });
  assert.equal(silentBlack.ok, false);
  assert.match(silentBlack.failures.join('; '), /mostly silent/);
  assert.match(silentBlack.warnings.join('; '), /mostly black/);
  assert.equal(silentBlack.silenceRatio, 0.8);
  assert.equal(silentBlack.blackRatio, 0.9);

  const darkButAudible = evaluateMediaQuality({
    durationSec: 10,
    loudness: { integratedLufs: -16, truePeakDb: -2, lra: 6 },
    silenceSec: 1,
    blackSec: 9,
  });
  assert.equal(darkButAudible.ok, true, 'dark but audible content must not be rejected');
  assert.match(darkButAudible.warnings.join('; '), /mostly black/);
});

test('media quality evaluation downgrades dominant silence to a warning when silenceStrict is false', () => {
  const relaxed = evaluateMediaQuality({
    durationSec: 10,
    loudness: null,
    silenceSec: 8,
    blackSec: 0,
    silenceStrict: false,
  });
  assert.equal(relaxed.ok, true);
  assert.equal(relaxed.failures.length, 0);
  assert.match(relaxed.warnings.join('; '), /mostly silent/);
});

test('media quality evaluation still hard-fails essentially silent loudness when silenceStrict is false', () => {
  const essentiallySilent = evaluateMediaQuality({
    durationSec: 10,
    loudness: { integratedLufs: -70, truePeakDb: -60, lra: 0 },
    silenceSec: 1,
    blackSec: 0,
    silenceStrict: false,
  });
  assert.equal(essentiallySilent.ok, false);
  assert.match(essentiallySilent.failures.join('; '), /essentially silent/);
});

async function generateTestMp4(outPath, { size = '1080x1920', duration = 2, tone = true } = {}) {
  const { ffmpeg } = resolveBinaries();
  assert.ok(ffmpeg, 'ffmpeg required for rendered output fixture');
  const audioFilter = tone ? 'sine=frequency=440:duration=2' : 'anullsrc=r=44100:cl=stereo';
  const res = await runProcess(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', `color=c=black:s=${size}:r=30:d=${duration}`,
    '-f', 'lavfi', '-i', `${audioFilter}`,
    '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ar', '44100', '-ac', '2',
    outPath,
  ]);
  assert.equal(res.code, 0, res.stderr.slice(-500));
}

test('checksum-aware reuse accepts intact output, rejects tampered/wrong-size output, and accepts legacy unverified valid output', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-render-reuse-'));
  try {
    const validPath = path.join(tmpRoot, 'valid.mp4');
    await generateTestMp4(validPath);
    const checksum = await computeFileSha256(validPath);
    const baseClip = {
      render_status: 'rendered', render_path: validPath, duration_sec: 2, render_checksum: checksum,
    };
    assert.equal((await isReusableRenderedOutput(baseClip)).ok, true, 'intact output with matching checksum should be reusable');
    assert.equal((await isReusableRenderedOutput({ ...baseClip, render_checksum: null })).ok, true, 'legacy output without checksum should probe-reuse');

    fs.appendFileSync(validPath, Buffer.from('tampered'));
    const tampered = await isReusableRenderedOutput(baseClip);
    assert.equal(tampered.ok, false);
    assert.match(tampered.reason, /checksum mismatch/);

    const wrongSizePath = path.join(tmpRoot, 'wrong-size.mp4');
    await generateTestMp4(wrongSizePath, { size: '320x240' });
    const wrongSize = await isReusableRenderedOutput({
      render_status: 'rendered', render_path: wrongSizePath, duration_sec: 2, render_checksum: await computeFileSha256(wrongSizePath),
    });
    assert.equal(wrongSize.ok, false);
    assert.match(wrongSize.reason, /resolution/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('full rendered output verification rejects essentially silent mostly-black output via media quality QA', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-render-quality-'));
  try {
    const silentBlackPath = path.join(tmpRoot, 'silent-black.mp4');
    await generateTestMp4(silentBlackPath, { duration: 4, tone: false });
    await assert.rejects(
      verifyRenderedOutput(silentBlackPath, { expectedDurationSec: 4 }),
      /mostly silent|mostly black|essentially silent/,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('rendered output checks can intentionally relax audio/dimension requirements for diagnostic use only', () => {
  const result = evaluateRenderedOutputMetadata({ durationSec: 1, width: 100, height: 100, hasAudio: false }, {
    requireAudio: false,
    requireRenderedDimensions: false,
  });
  assert.equal(result.ok, true);
});
