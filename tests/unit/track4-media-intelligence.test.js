import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../../server/app.js';
import { getConfig } from '../../server/config.js';
import { closeDb, getDb } from '../../server/db/connection.js';
import { createJobRecord, replaceClips, replaceTranscript } from '../../server/db/repositories.js';
import { buildEpisodicClips } from '../../server/hermes/episodic.js';
import { selectClipsWithHermes } from '../../server/hermes/cli.js';
import { resolveActiveBrandKit } from '../../server/pipeline/brand-kits.js';
import { diarizeTranscriptSegments } from '../../server/pipeline/diarize.js';
import { framingCacheKey, invalidateFramingCacheEntry } from '../../server/pipeline/framing.js';
import { buildComposeFilterSpec } from '../../server/pipeline/media-compose.js';
import { buildAtempoChain } from '../../server/pipeline/voiceover.js';
import { buildAssContent, buildClipCaptionCues, VALID_SUBTITLE_STYLES } from '../../server/subtitles.js';

function withTempEnv(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-t4-test-'));
  const prev = { ...process.env };
  process.env.CLIPSMITH_DATA_DIR = dir;
  process.env.CLIPSMITH_TTS_ALLOW_SYNTH = '1';
  return Promise.resolve().then(() => fn(dir)).finally(() => {
    closeDb();
    for (const k of Object.keys(process.env)) { if (!(k in prev)) delete process.env[k]; }
    Object.assign(process.env, prev);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

function writeTwoSpeakerWav(outPath) {
  const sr = 16000;
  const dur = 4;
  const buf = Buffer.alloc(44 + sr * dur * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + sr * dur * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(sr * dur * 2, 40);
  for (let i = 0; i < sr * dur; i++) {
    const t = i / sr;
    const freq = t < 2 ? 140 : 1200;
    const harm = t < 2 ? Math.sin(2 * Math.PI * 280 * t) * 0.4 : Math.sin(2 * Math.PI * 2400 * t) * 0.5;
    const sample = Math.max(-1, Math.min(1, Math.sin(2 * Math.PI * freq * t) * 0.6 + harm));
    buf.writeInt16LE(Math.round(sample * 24000), 44 + i * 2);
  }
  fs.writeFileSync(outPath, buf);
}

test('WHISPER_MAX_VRAM_MB config, framing cache key/invalidation, and atempo chain work cleanly', async () => {
  await withTempEnv(async dir => {
    process.env.WHISPER_MAX_VRAM_MB = '4096';
    assert.equal(getConfig().whisper.maxVramMb, 4096);
    assert.equal(framingCacheKey({ clipId: 'c1', startSec: 1, durationSec: 10, videoWidth: 1920, videoHeight: 1080 }), 'c1');
    const jobDir = path.join(dir, 'j1');
    fs.mkdirSync(jobDir, { recursive: true });
    fs.writeFileSync(path.join(jobDir, 'framing_cache.json'), JSON.stringify({ c1: { startSec: 1, durationSec: 10, plan: { keyframes: [] } } }));
    assert.equal(invalidateFramingCacheEntry(jobDir, 'c1'), true);
    assert.equal(invalidateFramingCacheEntry(jobDir, 'c1'), false);
    assert.ok(buildAtempoChain(2.5).includes('atempo=2.0'));
  });
});

test('acoustic speaker diarization distinguishes two contrasting speakers and persists labels', async () => {
  await withTempEnv(async dir => {
    const wavPath = path.join(dir, 'dual.wav');
    writeTwoSpeakerWav(wavPath);
    const segs = [
      { start: 0.05, end: 1.85, text: 'First speaker segment low pitch' },
      { start: 2.1, end: 3.9, text: 'Second speaker segment high pitch' },
    ];
    const diar = await diarizeTranscriptSegments({ audioPath: wavPath, segments: segs, maxSpeakers: 2 });
    assert.equal(diar.diarized, true);
    assert.ok(diar.speakers.length >= 2);
    assert.notEqual(diar.segments[0].speaker, diar.segments[1].speaker);

    const db = getDb();
    const { job } = createJobRecord(db, {
      source_type: 'file', source_path: wavPath, title: 'Diar Test', preset: 'podcast', reframe_mode: 'dynamic_crop', target_count: 2,
    });
    replaceTranscript(db, job.id, diar.segments);
    const stored = db.prepare('SELECT speaker FROM transcript_segments WHERE job_id = ? ORDER BY idx ASC').all(job.id);
    assert.ok(stored[0].speaker?.startsWith('SPEAKER_'));
    assert.notEqual(stored[0].speaker, stored[1].speaker);
  });
});

test('animated subtitle styles preserve word start/end timings, speaker tints, and brand kit fonts', () => {
  const cues = buildClipCaptionCues({
    segments: [{
      speaker: 'SPEAKER_01',
      words: [
        { word: 'Watch', start: 10.0, end: 10.4 },
        { word: 'this!', start: 10.45, end: 11.0 },
      ],
    }],
    clipStart: 10,
    clipEnd: 15,
  });
  assert.equal(cues[0].speaker, 'SPEAKER_01');
  assert.equal(cues[0].words[0].startSec, 0);
  assert.ok(cues[0].words[1].endSec > cues[0].words[0].endSec);

  for (const style of VALID_SUBTITLE_STYLES) {
    const ass = buildAssContent({
      cues, hook: 'Epic Hook', clipDuration: 5, subtitleStyle: style,
      brandKit: { font_name: 'Inter Black', primary_color: '&H00112233', secondary_color: '&H00FFFFFF' },
    });
    assert.ok(ass.includes('Style: Caption,Inter Black'), `Font missing for style ${style}`);
    if (style === 'pop') assert.ok(ass.includes('\\fscx112\\fscy112'));
    if (style === 'glow') assert.ok(ass.includes('\\blur4'));
    if (style === 'box') assert.ok(ass.includes(',3,14,'));
    if (style === 'highlight') assert.ok(ass.includes('\\1c&H00112233'));
  }
});

test('Brand Kits, B-Roll overlays, Voice-Over TTS & multi-input compose filtergraph integrate cleanly via HTTP API', async () => {
  await withTempEnv(async dir => {
    const dummyMp4 = path.join(dir, 'clip_src.mp4');
    const logoPng = path.join(dir, 'logo.png');
    const introMp4 = path.join(dir, 'intro.mp4');
    const brollMp4 = path.join(dir, 'broll.mp4');
    for (const p of [dummyMp4, introMp4, brollMp4]) fs.writeFileSync(p, Buffer.from('00000018667479706d703432', 'hex'));
    fs.writeFileSync(logoPng, Buffer.from('89504e470d0a1a0a', 'hex'));

    const db = getDb();
    const { job } = createJobRecord(db, {
      source_type: 'file', source_path: dummyMp4, title: 'Studio Job', preset: 'podcast',
      reframe_mode: 'dynamic_crop', discovery_mode: 'episodic', target_count: 2,
    });
    db.prepare('UPDATE jobs SET duration_sec = 400 WHERE id = ?').run(job.id);
    const [clip] = replaceClips(db, job.id, [{
      hook: 'Episode 1 Opening', caption: 'Cap', rationale: 'Strong', tags: ['story'],
      score: 90, duration_sec: 120, start_sec: 0, end_sec: 120, start_label: '00:00', end_label: '02:00',
      subtitle_style: 'pop', episode_index: 1,
    }]);

    const app = createApp({ disableWorker: true });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const port = app.address().port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const kit = await (await fetch(`${base}/api/brand-kits`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Channel Dark', font_name: 'Montserrat', primary_color: '#ff3366' }),
      })).json();
      assert.equal(kit.primary_color, '&H006633FF');

      const upRes = await fetch(`${base}/api/brand-kits/${kit.id}/upload?kind=logo`, {
        method: 'POST', headers: { 'X-Filename': 'mark.png' }, body: fs.readFileSync(logoPng),
      });
      assert.equal(upRes.status, 200);
      await fetch(`${base}/api/jobs/${job.id}/brand-kit`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ brand_kit_id: kit.id }),
      });

      const asset = await (await fetch(`${base}/api/broll`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Neon City', tags: ['city'], local_path: brollMp4 }),
      })).json();
      const ovRes = await fetch(`${base}/api/clips/${clip.id}/overlays`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ asset_id: asset.id, start_sec: 2, end_sec: 5, mode: 'cutaway' }),
      });
      assert.equal(ovRes.status, 201);

      const voRes = await fetch(`${base}/api/clips/${clip.id}/voiceover`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(voRes.status, 201);
      const { voiceover } = await voRes.json();
      assert.ok(fs.existsSync(voiceover.audio_path));

      const autoOvRes = await fetch(`${base}/api/clips/${clip.id}/overlays/auto`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'cutaway', max_overlays: 2 }),
      });
      assert.equal(autoOvRes.status, 201);
      const autoOvJson = await autoOvRes.json();
      assert.ok(autoOvJson.overlays.length >= 1);

      replaceTranscript(db, job.id, [
        { idx: 0, start_sec: 1, end_sec: 8, text: 'Hello', speaker: 'SPEAKER_01' },
      ]);
      const spkMatch = await (await fetch(`${base}/api/clips?job_id=${job.id}&speaker=SPEAKER_01`)).json();
      const spkMiss = await (await fetch(`${base}/api/clips?job_id=${job.id}&speaker=SPEAKER_99`)).json();
      assert.equal(spkMatch.length, 1);
      assert.equal(spkMiss.length, 0);

      const activeKit = resolveActiveBrandKit(db, kit.id);
      const spec = buildComposeFilterSpec({
        baseVideoChain: "scale=1080:1920,ass='c.ass'",
        audioBaseFilter: 'afade=t=in:st=0:d=0.05',
        clipDuration: 15,
        escapedAss: 'c.ass',
        brandKit: { ...activeKit, intro_path: introMp4 },
        introMeta: { durationSec: 2.5, hasAudio: false },
        overlays: [{ local_path: brollMp4, start_sec: 2, end_sec: 5, mode: 'pip', opacity: 0.9 }],
        voiceover,
      });
      assert.ok(spec.filterComplex.includes('overlay=W-w-36:260'));
      assert.ok(spec.filterComplex.includes('amix=inputs=2'));
      assert.ok(spec.filterComplex.includes('concat=n=2:v=1:a=1'));
      assert.equal(spec.expectedDurationSec, 17.5);

      // Episodic job allows >60s recut bounds via HTTP PUT /api/clips.
      const recutRes = await fetch(`${base}/api/clips`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: clip.id, start_sec: 10, end_sec: 190, subtitle_style: 'glow' }),
      });
      assert.equal(recutRes.status, 200);
      const updated = await recutRes.json();
      assert.equal(updated.duration_sec, 180);
      assert.equal(updated.subtitle_style, 'glow');
    } finally {
      await new Promise(r => app.close(r));
    }
  });
});

test('episodic discovery mode slices coherent chronological chapters with episode_index', async () => {
  const chapters = [
    { start_time: 0, end_time: 140, title: 'Intro & Setup' },
    { start_time: 140, end_time: 320, title: 'Deep Technical Dive' },
  ];
  const segments = [
    { start_sec: 5, end_sec: 60, text: 'Opening setup explanation.' },
    { start_sec: 150, end_sec: 280, text: 'Core technical walkthrough and architecture.' },
  ];
  const eps = buildEpisodicClips({ segments, chapters, durationSec: 340, preset: 'podcast' });
  assert.equal(eps.length, 2);
  assert.equal(eps[0].episode_index, 1);
  assert.equal(eps[1].episode_index, 2);
  assert.equal(eps[0].hook, 'Intro & Setup');

  const res = await selectClipsWithHermes({
    job: { preset: 'podcast', discovery_mode: 'episodic', target_count: 4 },
    segments,
    chapters,
    durationSec: 340,
    memory: [],
  });
  assert.equal(res.mode, 'episodic_chapters');
  assert.equal(res.clips.length, 2);
});
