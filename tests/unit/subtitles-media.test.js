import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase, createJobRecord, replaceClips } from '../../server/db.js';
import { runProcess } from '../../server/hermes.js';
import { promoteRenderedFile } from '../../server/infra/process.js';
import { resolveBinaries } from '../../server/paths.js';
import {
  analyzeDynamicCrop,
  assertClipSeekSync,
  buildDynamicCropFilter,
  buildVideoFilter,
  createFfmpegProgressParser,
  createYtdlpProgressParser,
  formatEta,
  generateKeyframeGrid,
  parseShowinfoPts,
  probeHardwareCapabilities,
  probeMedia,
  probeWhisperRuntime,
  renderSingleClip,
  resolveVideoDecodeArgs,
  resolveVideoEncoderArgs,
  selectNvencProfile,
  verifyMediaContinuity,
} from '../../server/pipeline.js';
import { renderAndPromoteClip } from '../../server/pipeline/stages/render-clip.js';
import { buildYtdlpDownloadArgs, buildYtdlpFormat, executeIngestStage } from '../../server/pipeline/stages/ingest.js';
import {
  buildAssContent,
  buildClipCaptionCues,
  buildSrtContent,
  escapeFfmpegFilterPath,
} from '../../server/subtitles.js';

test('Subtitle timing aligns to clip start and escapes Windows FFmpeg paths', () => {
  const segments = [
    {
      start_sec: 10.0,
      end_sec: 14.0,
      text: 'Hello everyone welcome to this clip',
      words: [
        { start: 10.0, end: 10.5, word: 'Hello' },
        { start: 10.5, end: 11.1, word: 'everyone' },
        { start: 11.1, end: 11.6, word: 'welcome' },
        { start: 11.6, end: 12.1, word: 'to' },
        { start: 12.1, end: 12.6, word: 'this' },
        { start: 12.6, end: 13.2, word: 'clip.' },
      ],
    },
  ];
  const cues = buildClipCaptionCues({ segments, clipStart: 10.0, clipEnd: 15.0 });
  assert.ok(cues.length >= 2);
  assert.equal(cues[0].start, 0);
  assert.ok(cues[cues.length - 1].end <= 5.0);

  const ass = buildAssContent({ cues, hook: 'Watch this', clipDuration: 5 });
  assert.ok(ass.includes('PlayResX: 1080'));
  assert.ok(ass.includes('Dialogue: 1,0:00:00.00'));

  const srt = buildSrtContent({ cues });
  assert.ok(srt.includes('00:00:00,000 -->'));

  assert.equal(
    escapeFfmpegFilterPath('C:\\Users\\test\\subs\\a.ass'),
    'C\\:/Users/test/subs/a.ass'
  );
});

test('Subtitle builders escape ASS backslashes, support karaoke & clean modes, and build split_screen filtergraph', () => {
  const cues = [{ start: 0, end: 1, text: 'a \\pos(10,10) b --> c' }];
  const ass = buildAssContent({ cues, hook: 'h\\{x}', clipDuration: 2 });
  assert.ok(/\\\\pos/.test(ass), `expected escaped backslash in ASS, got: ${ass.split('\n').at(-2)}`);
  const srt = buildSrtContent({ cues });
  assert.ok(srt.includes('a \\pos(10,10) b - -> c'), `SRT arrow must be neutralized: ${srt}`);

  const wordSegs = [{
    start_sec: 5, end_sec: 9, text: 'Hello awesome world!',
    words: [
      { start: 5.0, end: 5.4, word: 'Hello' },
      { start: 5.4, end: 5.9, word: 'awesome' },
      { start: 5.9, end: 6.5, word: 'world!' },
    ],
  }];
  const wordCues = buildClipCaptionCues({ segments: wordSegs, clipStart: 5, clipEnd: 10 });
  const karaokeAss = buildAssContent({ cues: wordCues, hook: 'Big moment', clipDuration: 5, subtitleStyle: 'karaoke', showHookBanner: true });
  assert.ok(karaokeAss.includes('{\\kf'), 'Expected ASS karaoke \\kf timing tags');
  assert.ok(karaokeAss.includes('Dialogue: 1,0:00:00.00'), 'Expected Hook dialogue when showHookBanner=true');

  const cleanAss = buildAssContent({ cues: wordCues, hook: 'Big moment', clipDuration: 5, subtitleStyle: 'clean', showHookBanner: false });
  assert.ok(!cleanAss.includes('Hook,,0,0,0,,Big moment'), 'Clean style must omit burned top hook banner');
  assert.ok(!cleanAss.includes('{\\kf'), 'Clean style uses crisp static lines instead of karaoke tags');

  const splitFilter = buildVideoFilter({ isPortrait: false, reframeMode: 'split_screen', escapedAss: 'a.ass' });
  assert.ok(splitFilter.includes('crop=1080:680') && splitFilter.includes('crop=1080:1240') && splitFilter.includes('vstack=inputs=2'));
  assert.equal(splitFilter.includes('setpts=PTS-STARTPTS'), false, 'Video filter must not decouple video PTS via independent setpts');

  const brSplit = buildVideoFilter({
    isPortrait: false,
    reframeMode: 'split_screen',
    escapedAss: 'a.ass',
    webcamBox: { x: 0.68, y: 0.64, w: 0.32, h: 0.36 },
  });
  assert.ok(brSplit.includes('crop=iw*0.32:ih*0.36:iw*0.68:ih*0.64'), `Expected dynamic bottom-right webcam crop, got: ${brSplit}`);
});

test('Seek guard parses showinfo PTS, verifies A/V sync during clip render, and rejects desynced streams', async () => {
  const parsed = parseShowinfoPts(
    '[Parsed_showinfo_0 @ 0x1] n:0 pts:10800 pts_time:2442.24 duration:640\n' +
    '[Parsed_ashowinfo_0 @ 0x2] n:0 pts:0 pts_time:674.52 fmt:fltp'
  );
  assert.equal(parsed.videoPts, 2442.24);
  assert.equal(parsed.audioPts, 674.52);

  const { ffmpeg } = resolveBinaries();
  assert.ok(ffmpeg, 'ffmpeg binary required');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-avsync-'));
  try {
    const cleanSrc = path.join(tmpDir, 'clean.mp4');
    const mkClean = await runProcess(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=10',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', cleanSrc,
    ]);
    assert.equal(mkClean.code, 0);

    await verifyMediaContinuity(cleanSrc, 10);

    const assPath = path.join(tmpDir, 'clip.ass');
    fs.writeFileSync(assPath, buildAssContent({
      cues: [{ start: 0.2, end: 2.5, text: 'Synced line' }],
      hook: 'Sync test',
      clipDuration: 4,
    }), 'utf8');
    const outClip = path.join(tmpDir, 'rendered.mp4');
    await renderSingleClip({
      sourcePath: cleanSrc,
      clip: { id: 'c1', start_sec: 4.5, end_sec: 8.5 },
      outputPath: outClip,
      subtitlePath: assPath,
      videoWidth: 640,
      videoHeight: 360,
      reframeMode: 'blur_fit',
    });
    assert.ok(fs.existsSync(outClip) && fs.statSync(outClip).size > 1000);

    // Create a broken file whose video stream ends at 2s while audio continues for 10s.
    const brokenSrc = path.join(tmpDir, 'broken.mp4');
    const mkBroken = await runProcess(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', brokenSrc,
    ]);
    assert.equal(mkBroken.code, 0);

    await assert.rejects(
      () => verifyMediaContinuity(brokenSrc, 10),
      /corrupted|missing|desync|gap/i
    );
    await assert.rejects(
      () => renderSingleClip({
        sourcePath: brokenSrc,
        clip: { id: 'c2', start_sec: 5.0, end_sec: 8.0 },
        outputPath: path.join(tmpDir, 'bad.mp4'),
        subtitlePath: assPath,
        videoWidth: 640,
        videoHeight: 360,
        reframeMode: 'blur_fit',
      }),
      /unavailable|desync|corrupted/i
    );

    const dynCropExpr = buildDynamicCropFilter([{ t: 0, x: 0.1, cut: false }, { t: 2, x: 0.85, cut: false }]);
    assert.ok(dynCropExpr.includes('crop=trunc(ih*9/16/2)*2:ih:'));
    assert.ok(dynCropExpr.includes('clip((t-'));
    const dynFilter = buildVideoFilter({
      isPortrait: false,
      reframeMode: 'dynamic_crop',
      escapedAss: 'a.ass',
      dynamicCropExpr: dynCropExpr,
    });
    assert.ok(dynFilter.includes('lanczos') && dynFilter.includes('unsharp'));
    assert.ok(dynFilter.indexOf('unsharp') < dynFilter.indexOf('scale=1080:1920'), 'unsharp should run pre-scale on cropped region');

    const centerFilter = buildVideoFilter({ isPortrait: false, reframeMode: 'center_crop', escapedAss: 'a.ass' });
    assert.ok(centerFilter.indexOf('crop=') < centerFilter.indexOf('scale=1080:1920'), 'center_crop should crop 9:16 before scaling');

    const blurFilter = buildVideoFilter({ isPortrait: false, reframeMode: 'blur_fit', escapedAss: 'a.ass' });
    assert.ok(blurFilter.includes('scale=270:480') && blurFilter.includes('boxblur=6:2'), 'blur_fit should blur at quarter-res for GPU throughput');

    const dualFilter = buildVideoFilter({
      isPortrait: false,
      reframeMode: 'dynamic_crop',
      escapedAss: 'a.ass',
      dualSpeaker: true,
    });
    assert.ok(dualFilter.includes('scale=1080:960') && dualFilter.includes('vstack=inputs=2'));

    const dynSrc = path.join(tmpDir, 'dyn_src.mp4');
    const mkDyn = await runProcess(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=25:d=4',
      '-f', 'lavfi', '-i', 'sine=frequency=520:duration=4',
      '-vf', "drawbox=x='if(lt(t,2),180,960)':y=200:w=140:h=220:color=white:t=fill",
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', dynSrc,
    ]);
    assert.equal(mkDyn.code, 0);

    const cropPlan = await analyzeDynamicCrop({
      sourcePath: dynSrc,
      startSec: 0,
      durationSec: 4,
    });
    assert.ok(Array.isArray(cropPlan.keyframes) && cropPlan.keyframes.length >= 1);

    const dynClipOut = path.join(tmpDir, 'dyn_rendered.mp4');
    await renderSingleClip({
      sourcePath: dynSrc,
      clip: { id: 'c3', start_sec: 0, end_sec: 4 },
      outputPath: dynClipOut,
      subtitlePath: assPath,
      videoWidth: 1280,
      videoHeight: 720,
      reframeMode: 'dynamic_crop',
    });
    const dynMeta = await probeMedia(dynClipOut);
    assert.equal(dynMeta.width, 1080);
    assert.equal(dynMeta.height, 1920);

    const events = [];
    const dlParse = createYtdlpProgressParser((pct, note) => events.push({ pct, note }));
    dlParse('[download] Destination: source.f137.mp4\n[download]  50.0% of    1.00GiB at    2.50MiB/s ETA 03:20\n');
    dlParse('[download] Destination: source.f140-1.m4a\n[download]  50.0% of  100.00MiB at    1.50MiB/s ETA 00:33\n');
    const vidEv = events.find(e => e.note.includes('2.50MiB/s'));
    const audEv = events.find(e => e.note.includes('1.50MiB/s'));
    assert.ok(vidEv && vidEv.note.includes('ETA 03:20') && vidEv.pct > 16);
    assert.ok(audEv && audEv.pct > vidEv.pct, 'Audio track progress must stay monotonic above video track');

    const ffTicks = [];
    const ffParse = createFfmpegProgressParser(20, info => ffTicks.push(info));
    ffParse('out_time_us=10000000\nspeed=4.0x\nprogress=continue\n');
    assert.equal(ffTicks.length, 1);
    assert.equal(ffTicks[0].ratio, 0.5);
    assert.equal(formatEta(ffTicks[0].etaSec), '3s');

    for (const h of [360, 480, 720, 1080]) {
      const fmt = buildYtdlpFormat(h);
      assert.ok(fmt.includes(`height<=${h}`), `format string must cap at ${h}p`);
      assert.ok(fmt.includes('[protocol!*=m3u8]'), 'format string must exclude m3u8/HLS');
    }
    const dlArgs = buildYtdlpDownloadArgs({ url: 'https://example.com/vod', jobDir: tmpDir, maxHeight: 480 });
    assert.ok(dlArgs.includes('--continue') && dlArgs.includes('--no-quiet') && dlArgs.includes('--progress') && dlArgs.includes('--newline'));
    assert.ok(dlArgs.includes('after_move:filepath') && dlArgs[dlArgs.indexOf('-f') + 1].includes('height<=480'));

    // Regression test for executeIngestStage URL path (exercises expectedBytes check, yt-dlp --no-quiet --progress, & cleanup)
    const { ytdlp: realYtdlp } = resolveBinaries();
    if (realYtdlp) {
      const vidBytes = fs.readFileSync(dynSrc);
      const mediaSrv = http.createServer((req, res) => {
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Content-Length': String(vidBytes.length),
          'Accept-Ranges': 'bytes',
        });
        res.end(req.method === 'HEAD' ? undefined : vidBytes);
      });
      await new Promise(resolve => mediaSrv.listen(0, '127.0.0.1', resolve));
      const mediaUrl = `http://127.0.0.1:${mediaSrv.address().port}/demo.mp4`;
      const ingestDb = createDatabase(':memory:');
      try {
        const jobDir = path.join(tmpDir, 'ingest-job');
        fs.mkdirSync(jobDir, { recursive: true });
        const b = createJobRecord(ingestDb, {
          source_type: 'url',
          stream_url: mediaUrl,
          title: 'Local HTTP Ingest Test',
          source_quality: '480',
          authorized: true,
        });
        const ingestEvents = [];
        const prevAllowPrivate = process.env.CLIPSMITH_ALLOW_PRIVATE_URLS;
        process.env.CLIPSMITH_ALLOW_PRIVATE_URLS = '1';
        let summary;
        try {
          summary = await executeIngestStage({
            db: ingestDb,
            jobId: b.job.id,
            jobsDir: tmpDir,
            jobDir,
            fromStage: 'ingest',
            registerChild: () => {},
            onProgress: ev => ingestEvents.push(ev),
          });
        } finally {
          if (prevAllowPrivate === undefined) delete process.env.CLIPSMITH_ALLOW_PRIVATE_URLS;
          else process.env.CLIPSMITH_ALLOW_PRIVATE_URLS = prevAllowPrivate;
        }
        assert.ok(summary.includes('Acquired VOD via yt-dlp'));
        assert.ok(ingestEvents.some(e => e.progress >= 90));
      } finally {
        ingestDb.close();
        mediaSrv.closeAllConnections?.();
        await new Promise(r => mediaSrv.close(r));
      }
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
});

test('promoteRenderedFile recovers from destination locks and assertClipSeekSync clamps near EOF', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-promote-'));
  try {
    const dest = path.join(tmpDir, 'clip-a.mp4');
    const src1 = path.join(tmpDir, 'clip-a.1.tmp.mp4');
    fs.writeFileSync(src1, 'v1-mp4');
    const promoted1 = await promoteRenderedFile(src1, dest, { attempts: 2 });
    assert.equal(promoted1, dest);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'v1-mp4');
    assert.equal(fs.existsSync(src1), false);

    // Simulate persistent Windows NTFS lock on `dest` so promotion falls back to a versioned file cleanly.
    const origRename = fs.promises.rename.bind(fs.promises);
    const origCopyFile = fs.promises.copyFile.bind(fs.promises);
    t.mock.method(fs.promises, 'rename', async (from, to) => {
      if (to === dest) {
        const err = new Error('locked');
        err.code = 'EPERM';
        throw err;
      }
      return origRename(from, to);
    });
    t.mock.method(fs.promises, 'copyFile', async (from, to) => {
      if (to === dest) {
        const err = new Error('locked');
        err.code = 'EBUSY';
        throw err;
      }
      return origCopyFile(from, to);
    });

    const src2 = path.join(tmpDir, 'clip-a.2.tmp.mp4');
    fs.writeFileSync(src2, 'v2-mp4');
    const promoted2 = await promoteRenderedFile(src2, dest, { attempts: 2 });
    assert.notEqual(promoted2, dest);
    assert.equal(path.dirname(promoted2), tmpDir);
    assert.ok(path.basename(promoted2).startsWith('clip-a-'));
    assert.equal(fs.readFileSync(promoted2, 'utf8'), 'v2-mp4');
    assert.equal(fs.existsSync(src2), false);

    // Clip near EOF should clamp seek probes inside sourceDuration without overshooting EOF.
    const { ffmpeg } = resolveBinaries();
    if (ffmpeg) {
      const eofMp4 = path.join(tmpDir, 'short-5s.mp4');
      await runProcess(ffmpeg, [
        '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=5',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=5',
        '-c:v', 'libx264', '-preset', 'ultrafast',
        '-c:a', 'aac',
        eofMp4,
      ]);
      await assertClipSeekSync(eofMp4, 4.5, 4, { sourceDuration: 5 });
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
});

test('Workstream 1 EPERM repro: dual src+dest lock fallback, structured error context, and on-demand tmp+promote path', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-eperm-'));
  const prevDataDir = process.env.CLIPSMITH_DATA_DIR;
  process.env.CLIPSMITH_DATA_DIR = tmpDir;
  const db = createDatabase(':memory:');
  try {
    // 1) Transient src lock + persistent dest lock must retry versioned promotion and emit structured metadata
    const dest = path.join(tmpDir, 'locked-clip.mp4');
    const src = path.join(tmpDir, 'locked-clip.1.tmp.mp4');
    fs.writeFileSync(dest, 'in-use-dest');
    fs.writeFileSync(src, 'fresh-src');

    const origRename = fs.promises.rename.bind(fs.promises);
    const origCopyFile = fs.promises.copyFile.bind(fs.promises);
    let altRenameFailures = 2;
    const renameMock = t.mock.method(fs.promises, 'rename', async (from, to) => {
      if (to === dest) {
        const err = new Error('dest locked');
        err.code = 'EPERM';
        throw err;
      }
      if (from === src && altRenameFailures > 0) {
        altRenameFailures--;
        const err = new Error('src momentarily held');
        err.code = 'EBUSY';
        throw err;
      }
      return origRename(from, to);
    });
    const copyMock = t.mock.method(fs.promises, 'copyFile', async (from, to) => {
      if (to === dest) {
        const err = new Error('dest locked copy');
        err.code = 'EBUSY';
        throw err;
      }
      if (from === src) {
        const err = new Error('src momentarily held copy');
        err.code = 'EBUSY';
        throw err;
      }
      return origCopyFile(from, to);
    });

    let promoMeta = null;
    const promoted = await promoteRenderedFile(src, dest, {
      attempts: 3,
      retryDelayBaseMs: 5,
      onPromoted: meta => { promoMeta = meta; },
    });
    assert.notEqual(promoted, dest);
    assert.equal(fs.readFileSync(promoted, 'utf8'), 'fresh-src');
    assert.ok(promoMeta && promoMeta.attemptsUsed >= 3 && promoMeta.lockCodes.includes('EPERM') && promoMeta.lockCodes.includes('EBUSY'));

    // 2) Permanent lock must include structured promotionContext on error
    const deadSrc = path.join(tmpDir, 'dead.tmp.mp4');
    const deadDest = path.join(tmpDir, 'dead.mp4');
    fs.writeFileSync(deadSrc, 'x');
    renameMock.mock.mockImplementation(async () => { const e = new Error('perm'); e.code = 'EPERM'; throw e; });
    copyMock.mock.mockImplementation(async () => { const e = new Error('busy'); e.code = 'EBUSY'; throw e; });
    await assert.rejects(
      () => promoteRenderedFile(deadSrc, deadDest, { attempts: 2, retryDelayBaseMs: 5 }),
      err => Boolean(err.promotionContext && err.promotionContext.attemptsUsed >= 2 && err.message.includes('EPERM'))
    );
    renameMock.mock.restore();
    copyMock.mock.restore();

    // 3) renderAndPromoteClip (server/pipeline/stages/render-clip.js) must encode via tmpPath + promoteRenderedFile and return promoted path
    const { ffmpeg } = resolveBinaries();
    if (ffmpeg) {
      const srcMp4 = path.join(tmpDir, 'src-on-demand.mp4');
      await runProcess(ffmpeg, [
        '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=6',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=6',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac',
        srcMp4,
      ]);
      const b = createJobRecord(db, {
        source_type: 'file', stream_url: '', source_path: srcMp4, title: 'OnDemand EPERM Repro', target_count: 2,
      });
      const [clip] = replaceClips(db, b.job.id, [{
        start_sec: 0, end_sec: 4, duration_sec: 4, start_label: '0:00', end_label: '0:04',
        hook: 'On demand lock test', caption: 'c', excerpt: 'e', rationale: 'r', tags: ['moment'],
        score: 85, base_score: 85, feedback_boost: 0, render_status: 'not_rendered',
      }]);
      const lockedOutPath = path.join(tmpDir, 'jobs', b.job.id, 'clips', `${clip.id}.mp4`);
      fs.mkdirSync(path.dirname(lockedOutPath), { recursive: true });
      fs.writeFileSync(lockedOutPath, 'locked-existing-file');

      const origRen = fs.promises.rename.bind(fs.promises);
      const origCpy = fs.promises.copyFile.bind(fs.promises);
      t.mock.method(fs.promises, 'rename', async (from, to) => {
        if (path.resolve(to) === path.resolve(lockedOutPath)) {
          const e = new Error('browser holding mp4');
          e.code = 'EPERM';
          throw e;
        }
        return origRen(from, to);
      });
      t.mock.method(fs.promises, 'copyFile', async (from, to) => {
        if (path.resolve(to) === path.resolve(lockedOutPath)) {
          const e = new Error('browser holding mp4');
          e.code = 'EBUSY';
          throw e;
        }
        return origCpy(from, to);
      });

      const rendered = await renderAndPromoteClip({
        db,
        job: b.job,
        clip,
        clipsDir: path.dirname(lockedOutPath),
        jobsDir: path.join(tmpDir, 'jobs'),
      });
      assert.equal(rendered.aborted, false);
      assert.notEqual(path.resolve(rendered.finalPath), path.resolve(lockedOutPath));
      assert.ok(fs.existsSync(rendered.finalPath));
    }
  } finally {
    db.close();
    if (prevDataDir === undefined) delete process.env.CLIPSMITH_DATA_DIR;
    else process.env.CLIPSMITH_DATA_DIR = prevDataDir;
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
});

test('GPU acceleration: adaptive NVENC profiles, CUDA scale/preview args, portrait render, keyframe grid, and Whisper CUDA probe', async () => {
  // 1) Dynamic NVENC profile selection adapts to workload and encoder pressure
  assert.deepEqual(selectNvencProfile({ purpose: 'preview' }), { preset: 'p2', cq: 26, tuneHq: false, lookahead: 0, tier: 'preview' });
  assert.deepEqual(selectNvencProfile({ mode: 'eco' }), { preset: 'p3', cq: 23, tuneHq: false, lookahead: 0, tier: 'fast' });
  assert.deepEqual(selectNvencProfile({ encoderUtilPct: 90, renderWorkers: 4 }), { preset: 'p3', cq: 23, tuneHq: false, lookahead: 0, tier: 'fast' });
  assert.deepEqual(selectNvencProfile({ mode: 'max', encoderUtilPct: 10, vramFreeMb: 3000 }), { preset: 'p4', cq: 20, tuneHq: true, lookahead: 12, tier: 'hq' });
  assert.deepEqual(selectNvencProfile({ mode: 'auto', encoderUtilPct: 40, vramFreeMb: 3000, renderWorkers: 5 }), { preset: 'p4', cq: 21, tuneHq: true, lookahead: 0, tier: 'balanced' });

  // 2) CUDA scale filter and hwOutputCuda flags behave deterministically
  const cudaPortrait = buildVideoFilter({ isPortrait: true, reframeMode: 'dynamic_crop', escapedAss: 'a.ass', useCudaScale: true });
  assert.ok(cudaPortrait.includes('scale_cuda=1080:1920') && cudaPortrait.includes('hwdownload,format=nv12'));

  const prevEnc = process.env.CLIPSMITH_ENCODER;
  process.env.CLIPSMITH_ENCODER = 'cpu';
  assert.deepEqual(await resolveVideoDecodeArgs({ hwaccelOutputCuda: true }), []);
  if (prevEnc === undefined) delete process.env.CLIPSMITH_ENCODER;
  else process.env.CLIPSMITH_ENCODER = prevEnc;

  const hw = await probeHardwareCapabilities({ force: true });
  if (hw.hasNvenc && hw.hasCudaDecode) {
    const decCuda = await resolveVideoDecodeArgs({ hwaccelOutputCuda: true });
    assert.deepEqual(decCuda, ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda']);
    const pvArgs = await resolveVideoEncoderArgs({ purpose: 'preview', hwOutputCuda: true });
    assert.ok(pvArgs.includes('h264_nvenc') && !pvArgs.includes('-pix_fmt'));
  } else {
    assert.deepEqual(await resolveVideoDecodeArgs({ hwaccelOutputCuda: true }), []);
    const pvArgs = await resolveVideoEncoderArgs({ purpose: 'preview', hwOutputCuda: true });
    assert.ok(pvArgs.includes('-c:v') && !pvArgs.includes('h264_nvenc'));
  }

  // 3) Whisper CUDA probe imports audio_decode cleanly when .venv is present, and degrades safely when absent
  const whisperRt = await probeWhisperRuntime({ force: true });
  const hasVenv = fs.existsSync(path.join(process.cwd(), '.venv', 'Scripts', 'python.exe'))
    || fs.existsSync(path.join(process.cwd(), '.venv', 'bin', 'python'));
  if (hasVenv) {
    assert.equal(whisperRt.available, true, `Expected Python/Whisper runtime probe to succeed, got: ${JSON.stringify(whisperRt)}`);
  } else {
    assert.equal(typeof whisperRt.available, 'boolean');
    assert.ok(['cuda', 'cpu_int8', 'unavailable'].includes(whisperRt.device));
  }

  // 4) Real portrait clip render (scale_cuda path on GPU hosts) + multi-seek keyframe grid
  const { ffmpeg } = resolveBinaries();
  assert.ok(ffmpeg);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-gpu-'));
  try {
    const portraitSrc = path.join(tmpDir, 'portrait.mp4');
    const mk = await runProcess(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=25:duration=4',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      portraitSrc,
    ]);
    assert.equal(mk.code, 0);

    const assPath = path.join(tmpDir, 'clip.ass');
    fs.writeFileSync(assPath, buildAssContent({
      cues: [{ start: 0.2, end: 2.2, text: 'GPU accelerated' }],
      hook: 'Portrait GPU',
      clipDuration: 3,
    }), 'utf8');

    const outMp4 = path.join(tmpDir, 'portrait_out.mp4');
    await renderSingleClip({
      sourcePath: portraitSrc,
      clip: { id: 'gpu-portrait', start_sec: 0, end_sec: 3 },
      outputPath: outMp4,
      subtitlePath: assPath,
      videoWidth: 720,
      videoHeight: 1280,
      reframeMode: 'dynamic_crop',
    });
    assert.ok(fs.existsSync(outMp4) && fs.statSync(outMp4).size > 5000);

    const gridJpg = path.join(tmpDir, 'grid.jpg');
    const generated = await generateKeyframeGrid(portraitSrc, [0.5, 1.5, 2.5], gridJpg);
    assert.ok(generated && fs.existsSync(gridJpg) && fs.statSync(gridJpg).size > 2000);

    // Multi-audio + rotation metadata edge-case source must still render crisp 1080x1920 MP4
    const multiSrc = path.join(tmpDir, 'multi_rotated.mp4');
    const mkMulti = await runProcess(ffmpeg, [
      '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=4',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
      '-f', 'lavfi', '-i', 'sine=frequency=880:duration=4',
      '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0',
      '-metadata:s:v:0', 'rotate=90',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      multiSrc,
    ]);
    assert.equal(mkMulti.code, 0);
    const multiOut = path.join(tmpDir, 'multi_out.mp4');
    const multiRes = await renderSingleClip({
      sourcePath: multiSrc,
      clip: { id: 'edge-multi-rot', start_sec: 0, end_sec: 3 },
      outputPath: multiOut,
      subtitlePath: assPath,
      videoWidth: 1280,
      videoHeight: 720,
      reframeMode: 'blur_fit',
    });
    assert.ok(multiRes.verification.ok && multiRes.encoderUsed);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
