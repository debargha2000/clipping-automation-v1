import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { closeDb, getDb } from '../../server/db/connection.js';
import { buildPairwisePrompt, rerankCandidates } from '../../server/hermes/rerank.js';
import { resolveBinaries } from '../../server/paths.js';
import { buildVideoFilter } from '../../server/pipeline/media-filters.js';
import { probeMedia } from '../../server/pipeline/probe.js';
import { detectSportsMoments, sportsEventsToTimeline } from '../../server/pipeline/sports.js';
import { DUB_LANGUAGES, protectGlossaryTerms, restoreGlossaryTerms, translateSegments } from '../../server/pipeline/translate.js';
import { dubClipMultilingual, muxDualAudioMp4 } from '../../server/pipeline/tts.js';
import { buildAssContent } from '../../server/subtitles.js';

function withTempEnv(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-p3-'));
  const prev = { ...process.env };
  process.env.CLIPSMITH_DATA_DIR = dir;
  process.env.CLIPSMITH_DB_PATH = path.join(dir, 'test.db');
  process.env.CLIPSMITH_TTS_ALLOW_SYNTH = '1';
  return Promise.resolve().then(() => fn(dir)).finally(() => {
    closeDb();
    for (const k of Object.keys(process.env)) { if (!(k in prev)) delete process.env[k]; }
    Object.assign(process.env, prev);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('Phase 3 multilingual dubbing preserves glossary terms, generates SRT/ASS, and muxes dual audio', async () => {
  assert.equal(DUB_LANGUAGES.length, 19);
  const { masked, tokens } = protectGlossaryTerms('Welcome to ClipSmith Live', { ClipSmith: 'ClipSmith' });
  assert.ok(masked.includes('__GLOSS_0__'));
  assert.equal(restoreGlossaryTerms(`[es] ${masked}`, tokens), '[es] Welcome to ClipSmith Live');

  const tr = await translateSegments({
    segments: [{ start_sec: 0, end_sec: 2, text: 'Hello ClipSmith' }],
    targetLanguage: 'es',
    hermesInvoke: async () => '["Hola ClipSmith"]',
  });
  assert.equal(tr[0].text, 'Hola ClipSmith');

  await withTempEnv(async dir => {
    const { ffmpeg } = resolveBinaries();
    const db = getDb(process.env.CLIPSMITH_DB_PATH);
    db.prepare(`INSERT INTO jobs (id, source_type, stream_url, title, preset, reframe_mode, target_count, status, current_stage, created_at, updated_at) VALUES ('j_dub', 'file', '', 'Test', 'podcast', 'blur_fit', 2, 'done', 'package', '2026-01-01', '2026-01-01')`).run();
    const baseMp4 = path.join(dir, 'base.mp4');
    if (ffmpeg) {
      execFileSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=black:s=360x640:d=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-c:a', 'aac', baseMp4], { stdio: 'ignore' });
    }
    db.prepare(`INSERT INTO clips (id, job_id, hook, caption, rationale, score, base_score, duration_sec, start_sec, end_sec, start_label, end_label, render_status, render_path, created_at) VALUES ('c_dub', 'j_dub', 'Hola', 'Cap', 'Rat', 80, 80, 2, 0, 2, '0:00', '0:02', 'rendered', ?, '2026-01-01')`).run(ffmpeg ? baseMp4 : null);
    const clip = db.prepare('SELECT * FROM clips WHERE id = ?').get('c_dub');

    const dub = await dubClipMultilingual(db, {
      clip,
      transcript: [{ start_sec: 0, end_sec: 2, text: 'Testing dubbing pipeline' }],
      targetLanguage: 'es',
      dualAudio: Boolean(ffmpeg),
      jobsDir: path.join(dir, 'jobs'),
      hermesInvoke: async () => '["Probando doblaje"]',
    });
    assert.equal(dub.ok, true);
    assert.ok(fs.existsSync(dub.srtPath) && fs.existsSync(dub.assPath));
    if (ffmpeg) {
      assert.ok(dub.dualAudioVideoPath && fs.existsSync(dub.dualAudioVideoPath));
      const muxOut = path.join(dir, 'muxed.mp4');
      await muxDualAudioMp4({ videoPath: baseMp4, dubAudioPath: dub.voiceover.audio_path, outPath: muxOut, language: 'es' });
      assert.ok(fs.existsSync(muxOut));
    }
  });
});

test('Phase 3 sports detection, vertical live passthrough, and pairwise rerank work end-to-end', async () => {
  const { ffmpeg } = resolveBinaries();
  if (ffmpeg) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-p3-v-'));
    try {
      const sportVid = path.join(dir, 'sport.mp4');
      execFileSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'testsrc=size=640x360:d=3', '-f', 'lavfi', '-i', 'sine=frequency=3200:duration=3', '-c:v', 'libx264', '-c:a', 'aac', sportVid], { stdio: 'ignore' });
      const evts = await detectSportsMoments({ videoPath: sportVid, sport: 'soccer', durationSec: 3 });
      assert.ok(Array.isArray(evts));
      assert.ok(Array.isArray(sportsEventsToTimeline([{ peak_sec: 1.5, confidence: 0.8, type: 'goal' }], 3)));

      const vLive = path.join(dir, 'vlive.mp4');
      execFileSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=540x960:d=2', '-f', 'lavfi', '-i', 'anullsrc=d=2', '-c:v', 'libx264', '-c:a', 'aac', vLive], { stdio: 'ignore' });
      const meta = await probeMedia(vLive);
      assert.equal(meta.isVerticalLive, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  const vfPass = buildVideoFilter({ isPortrait: true, reframeMode: 'passthrough', escapedAss: 'a.ass' });
  assert.ok(vfPass.includes('pad=1080:1920'));
  const assPass = buildAssContent({ cues: [{ start: 0, end: 1, text: 'Chat safe', words: [] }], hook: 'Live', clipDuration: 2, safeAreaMarginV: 350 });
  assert.ok(assPass.includes(',350,1'));

  const prompt = buildPairwisePrompt({ hook: 'Clip 1', start_sec: 0, end_sec: 15, base_score: 70 }, { hook: 'Clip 2', start_sec: 20, end_sec: 35, base_score: 75 });
  assert.ok(prompt.includes('Clip A:') && prompt.includes('Clip B:'));
  const ranked = await rerankCandidates({
    candidates: [
      { id: 'c1', hook: 'Weak', start_sec: 0, end_sec: 10, score: 65 },
      { id: 'c2', hook: 'Banger', start_sec: 12, end_sec: 24, score: 68 },
    ],
    targetCount: 2,
    invokePair: async a => ({ winner: a.id === 'c2' ? 'A' : 'B', confidence: 0.9 }),
  });
  assert.equal(ranked[0].id, 'c2');
});
