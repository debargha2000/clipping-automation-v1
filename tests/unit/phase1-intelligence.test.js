import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { resolveBinaries } from '../../server/paths.js';
import { analyzeSpeakerAwareCrop } from '../../server/pipeline/framing-speaker.js';
import { buildMultiSpeakerSplitFilter } from '../../server/pipeline/framing-split.js';
import { buildComposeFilterSpec } from '../../server/pipeline/media-compose.js';
import { buildVideoFilter } from '../../server/pipeline/media-filters.js';
import { buildAssContent } from '../../server/subtitles.js';
import { buildHyperframesComposition, renderHyperframesOverlay } from '../../scripts/render-hyperframes.mjs';

test('Phase 1 speaker_aware framing executes Python YuNet/PyAV pipeline with diarized segments', async () => {
  const { ffmpeg, python } = resolveBinaries();
  if (!ffmpeg || !python) return;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-p1-'));
  try {
    const yunetOk = execFileSync(python, [
      '-c',
      'import sys; sys.path.insert(0, sys.argv[1]); import yunet_detector; d = yunet_detector.load_yunet(); assert d is not None; print("yunet_loaded")',
      path.join(process.cwd(), 'scripts'),
    ], { encoding: 'utf8' });
    assert.ok(yunetOk.includes('yunet_loaded'));

    const vid = path.join(dir, 'sample.mp4');
    execFileSync(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=25:duration=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', vid,
    ], { stdio: 'ignore' });

    const plan = await analyzeSpeakerAwareCrop({
      sourcePath: vid,
      startSec: 0,
      durationSec: 4,
      videoWidth: 1280,
      videoHeight: 720,
      jobDir: dir,
      clipId: 'c_spk_1',
      diarizedSegments: [
        { start_sec: 0, end_sec: 2.0, speaker: 'SPEAKER_00' },
        { start_sec: 2.0, end_sec: 4.0, speaker: 'SPEAKER_01' },
      ],
    });
    assert.ok(Array.isArray(plan.keyframes) && plan.keyframes.length >= 1);
    assert.equal(typeof plan.medianX, 'number');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 1 split-screen 2/3/4 speaker grids and webcam-over-gameplay filters build validly', () => {
  const s2 = buildMultiSpeakerSplitFilter({ speakerCount: 2 });
  assert.ok(s2.includes('vstack=inputs=2') && s2.includes('1080:960'));
  const s3 = buildMultiSpeakerSplitFilter({ speakerCount: 3 });
  assert.ok(s3.includes('hstack=inputs=2') && s3.includes('540:960') && s3.includes('1080:960'));
  const s4 = buildMultiSpeakerSplitFilter({ speakerCount: 4 });
  assert.ok(s4.includes('split=4') && s4.includes('[top]') && s4.includes('[bot]'));

  const vfGrid = buildVideoFilter({ isPortrait: false, reframeMode: 'split_screen', escapedAss: 'a.ass', diarizedSpeakerCount: 4 });
  assert.ok(vfGrid.includes('split=4'));

  const vfWebcam = buildVideoFilter({
    isPortrait: false,
    reframeMode: 'speaker_aware',
    escapedAss: 'a.ass',
    webcamBox: { x: 0.68, y: 0.0, w: 0.32, h: 0.36 },
  });
  assert.ok(vfWebcam.includes('iw*0.68') && vfWebcam.includes('vstack=inputs=2'));
});

test('Phase 1 HyperFrames animated caption composition generates WebM overlay & filter_complex', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-hf-'));
  try {
    const outWebm = path.join(dir, 'overlay.webm');
    const comp = buildHyperframesComposition({ clip: { hook: 'Watch this', duration_sec: 3 }, blocks: ['lower-third', 'subscribe'] });
    assert.equal(comp.blocks.length, 2);

    const rendered = await renderHyperframesOverlay({ clip: { hook: 'Watch this', duration_sec: 2 }, outWebm });
    assert.equal(rendered.ok, true);
    assert.ok(fs.existsSync(rendered.compPath));
    assert.ok(fs.statSync(outWebm).size > 0);

    const spec = buildComposeFilterSpec({
      baseVideoChain: 'scale=1080:1920',
      audioBaseFilter: 'anull',
      clipDuration: 2,
      escapedAss: 'a.ass',
      animatedOverlayPath: outWebm,
    });
    assert.ok(spec.extraInputs.includes('-c:v') && spec.extraInputs.includes('libvpx-vp9'));
    assert.ok(spec.filterComplex.includes('overlay=0:0:eof_action=pass'));

    const ass = buildAssContent({
      cues: [{ start: 0, end: 1.5, text: 'Animated line', words: [] }],
      hook: 'Boom',
      clipDuration: 3,
      subtitleStyle: 'animated',
    });
    assert.ok(ass.includes('\\fscx112'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
