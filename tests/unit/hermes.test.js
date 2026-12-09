import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from '../../server/db.js';
import {
  applyMemoryUpdatesToDb,
  buildHermesCliArgs,
  buildTranscriptPreviewForHermes,
  chunkTranscriptIntoChapters,
  classifyHermesFailure,
  compareScoringModels,
  computeFeedbackUpdates,
  dedupeRankedWindows,
  extractJsonArray,
  isHermesModelAccessError,
  listHermesModelsWithCaps,
  loadHermesCapabilitiesCatalog,
  normalizeCandidates,
  preflightHermesModel,
  resolveModelProvider,
  resolveModelReasoningCaps,
  runProcess,
  scoreClipWithMemory,
  selectClipsHeuristicFallback,
  selectClipsWithHermes,
  snapBoundsToWords,
  windowsTooClose,
} from '../../server/hermes.js';
import { runChaptersPool } from '../../server/hermes/chapters.js';
import { cleanHermesError } from '../../server/hermes/prompt.js';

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

  const wordSegs = [
    {
      start_sec: 8.0,
      end_sec: 28.0,
      text: 'Old tail. That new insight changed everything and here is the punchline!',
      words: [
        { start: 8.1, end: 8.6, word: 'Old' },
        { start: 8.7, end: 9.2, word: 'tail.' },
        { start: 10.2, end: 10.5, word: 'That' },
        { start: 10.6, end: 10.9, word: 'new' },
        { start: 11.0, end: 11.6, word: 'insight' },
        { start: 11.7, end: 12.4, word: 'changed' },
        { start: 12.5, end: 13.4, word: 'everything' },
        { start: 23.0, end: 23.3, word: 'and' },
        { start: 23.4, end: 23.7, word: 'here' },
        { start: 23.8, end: 24.0, word: 'is' },
        { start: 24.1, end: 24.3, word: 'the' },
        { start: 24.4, end: 25.1, word: 'punchline!' },
        { start: 26.8, end: 27.3, word: 'After' },
      ],
    },
  ];
  const snapped = snapBoundsToWords({ start: 11.2, end: 23.9, dur: 40, minLen: 8, maxLen: 58, segments: wordSegs });
  assert.ok(snapped && snapped.start <= 10.25 && snapped.start >= 9.9);
  assert.ok(snapped.end >= 25.1 && snapped.end <= 25.6);

  const tmpHermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-caps-'));
  try {
    fs.mkdirSync(path.join(tmpHermesHome, 'cache'), { recursive: true });
    fs.writeFileSync(path.join(tmpHermesHome, 'cache', 'reasoning_caps.json'), JSON.stringify({
      'https://openrouter.ai/api/v1/models': {
        caps: {
          'stealth/tinsel-alpha': { supports_reasoning: true, supported_efforts: ['max'], mandatory: true, supports_vision: true },
          'qwen/qwen4-35b-a3b': { supports_reasoning: true, supported_efforts: ['xhigh', 'high', 'low', 'none'], mandatory: false, supports_vision: true },
          'scaledown/toolcall:free': { supports_reasoning: false, supports_vision: false },
          'unknown/default-efforts': { supports_reasoning: true, supported_efforts: null, mandatory: false },
        },
      },
    }));
    const catalog = loadHermesCapabilitiesCatalog({ env: { HERMES_HOME: tmpHermesHome } });
    const tinselCaps = resolveModelReasoningCaps('stealth/tinsel-alpha', catalog);
    assert.deepEqual(tinselCaps.supportedEfforts, ['max']);
    assert.equal(tinselCaps.mandatory, true);

    const qwenCaps = resolveModelReasoningCaps('qwen/qwen4-35b-a3b', catalog);
    assert.deepEqual(qwenCaps.supportedEfforts, ['none', 'low', 'high', 'xhigh']);

    const noReasonCaps = resolveModelReasoningCaps('scaledown/toolcall:free', catalog);
    assert.deepEqual(noReasonCaps.supportedEfforts, ['none']);
    assert.equal(noReasonCaps.supportsReasoning, false);

    const fallbackCaps = resolveModelReasoningCaps('unknown/default-efforts', catalog);
    assert.deepEqual(fallbackCaps.supportedEfforts, ['low', 'medium', 'high']);

    const modelsList = listHermesModelsWithCaps('stealth/tinsel-alpha', catalog);
    assert.equal(modelsList[0].id, 'stealth/tinsel-alpha');
    assert.ok(modelsList.some(m => m.id === 'qwen/qwen4-35b-a3b'));

    // Chapter pool checkpoint & shouldAbort check
    const ckptFile = path.join(tmpHermesHome, 'score_checkpoints.json');
    fs.writeFileSync(ckptFile, JSON.stringify({
      key: 'ckpt-job:default:medium:all_best:8:2:gaming',
      chapters: {
        '0': [{ start_sec: 10, end_sec: 25, hook: 'Saved chapter 0', tags: ['clutch_play'], score: 90 }],
      },
    }));
    const aborted = await runChaptersPool({
      chaptersToScan: [
        { index: 0, startSec: 0, endSec: 300, segments: longSegs.slice(0, 5) },
        { index: 1, startSec: 300, endSec: 600, segments: longSegs.slice(30, 35) },
      ],
      targetCount: 8, isAllBest: true, excludedIntervals: [],
      cfg: { concurrency: 1, vision: false }, hermes: 'hermes', dur: 600,
      job: { id: 'ckpt-job', preset: 'gaming' }, discoveryMode: 'all_best',
      minLen: 10, maxLen: 58, memorySummary: [], feedbackNotes: [],
      audioPeaks: [], segments: longSegs, multimodalProfile: null,
      effectiveReasoning: 'medium', effectiveModel: null,
      normalize: x => x, buildChapterFallback: () => [],
      checkpointPath: ckptFile,
      shouldAbort: () => true,
    }).catch(e => e);
    assert.ok(aborted instanceof Error && aborted.message.includes('Paused'));

    // Provider/free cache prioritization + balanced JSON array extraction + billing error classification
    fs.writeFileSync(path.join(tmpHermesHome, 'cache', 'nous_recommended_cache.json'), JSON.stringify({
      'https://portal.nousresearch.com': {
        data: {
          freeRecommendedModels: [{ modelName: 'stealth/tinsel-alpha' }, { modelName: 'recursive/flint-v1.1:free' }],
          paidRecommendedModels: [{ modelName: 'thinkingmachines/inkling-2-small' }],
        },
      },
    }));
    fs.writeFileSync(path.join(tmpHermesHome, 'provider_models_cache.json'), JSON.stringify({
      nvidia: ['nvidia/nemotron-3.5-lightning-30b-a3b'],
      'openai-codex': ['gpt-6-luna'],
    }));
    const richCat = loadHermesCapabilitiesCatalog({ env: { HERMES_HOME: tmpHermesHome } });
    const richList = listHermesModelsWithCaps('stealth/tinsel-alpha', richCat);
    assert.equal(richList[0].tier, 'default');
    assert.equal(richCat.get('nvidia/nemotron-3.5-lightning-30b-a3b')?.provider, 'nvidia');
    assert.equal(richCat.get('gpt-6-luna')?.provider, 'openai-codex');
    assert.ok(richList.findIndex(m => m.id === 'nvidia/nemotron-3.5-lightning-30b-a3b') < richList.findIndex(m => m.id === 'qwen/qwen4-35b-a3b'));
    assert.equal(resolveModelProvider('nvidia/nemotron-3.5-lightning-30b-a3b', richCat), 'nvidia');
    const cliArgs = buildHermesCliArgs('medium', null, 'nvidia/nemotron-3.5-lightning-30b-a3b', resolveModelProvider('nvidia/nemotron-3.5-lightning-30b-a3b', richCat));
    assert.ok(cliArgs.includes('--provider') && cliArgs[cliArgs.indexOf('--provider') + 1] === 'nvidia' && cliArgs.includes('--safe-mode'));

    const proseWrapped = `Thinking [0:05-0:10]\n\`\`\`text\nignored\n\`\`\`\n\`\`\`json\n[{"start_sec":10,"end_sec":25,"hook":"Clutch",},]\n\`\`\`\nNote [done]`;
    assert.equal(extractJsonArray(proseWrapped)[0].hook, 'Clutch');
    assert.deepEqual(extractJsonArray('Quiet chapter — returning [] cleanly.'), []);
    assert.equal(isHermesModelAccessError("Billing or credits exhausted: HTTP 404: Model 'thinkingmachines/inkling-2-small' requires available credits."), true);
    assert.equal(isHermesModelAccessError("Model 'nvidia/foo' isn't available on Nous Portal."), true);
    assert.equal(isHermesModelAccessError('RateLimitError HTTP 429: Too Many Requests'), true);
    assert.equal(isHermesModelAccessError('temporary socket hang up'), false);
  } finally {
    fs.rmSync(tmpHermesHome, { recursive: true, force: true });
  }
  db.close();
});

test('Workstream 3 Hermes preflight repro: failure classification, fast global failover, and zero concurrent timeout storm', async () => {
  assert.equal(classifyHermesFailure('Process timed out after 180s').kind, 'timeout');
  assert.equal(classifyHermesFailure('Hermes response did not contain a valid JSON array of clips').kind, 'invalid_json');
  assert.equal(classifyHermesFailure("HTTP 404: Model 'bad/model' does not exist").kind, 'model_unavailable');
  assert.equal(classifyHermesFailure('Chapter 2 returned zero valid non-overlapping clips').kind, 'zero_clips');

  // 1) Preflight fails once on bad custom model (timeout), switches globally to CLI default before chapter pool
  const preflightCalls = [];
  const pf = await preflightHermesModel({
    hermes: 'hermes',
    model: 'thinkingmachines/inkling-2-small',
    reasoning: 'high',
    invokePreflight: async ({ model }) => {
      preflightCalls.push(model);
      if (model) throw new Error('Process timed out after 15s');
      return { ok: true };
    },
  });
  assert.deepEqual(preflightCalls, ['thinkingmachines/inkling-2-small', null]);
  assert.equal(pf.ok, true);
  assert.equal(pf.usedModel, null);
  assert.equal(pf.classification.kind, 'timeout');
  assert.ok(pf.note.includes('timeout') && pf.note.includes('switched'));

  // 2) Preflight failure on both custom & default (invalid JSON) short-circuits selectClipsWithHermes without chapter calls
  const db = createDatabase(':memory:');
  const prevHermesBin = process.env.HERMES_BIN;
  const prevHermesMode = process.env.HERMES_MODE;
  process.env.HERMES_BIN = process.execPath;
  process.env.HERMES_MODE = 'hermes';
  try {
    const memory = db.prepare('SELECT * FROM hermes_memory').all();
    const segs = Array.from({ length: 40 }, (_, i) => ({
      start_sec: i * 35,
      end_sec: i * 35 + 30,
      text: `Highlight moment ${i} with huge excitement and payoff!`,
    }));
    let chapterCalls = 0;
    const progressEvents = [];
    const badRes = await selectClipsWithHermes({
      job: { id: 'pf-fail-job', preset: 'gaming', discovery_mode: 'all_best', hermes_model: 'broken/json-model', min_score: 0 },
      segments: segs,
      durationSec: 1400,
      memory,
      invokePreflight: async () => { throw new Error('Hermes response did not contain a valid JSON array of clips'); },
      invokeWindow: async () => { chapterCalls++; return { parsed: [], rawResponse: '[]' }; },
      onProgress: ev => progressEvents.push(ev),
    });
    assert.equal(chapterCalls, 0, 'broken preflight must short-circuit before running any chapter calls');
    assert.equal(badRes.mode, 'heuristic_fallback');
    assert.ok(badRes.error && badRes.error.includes('invalid JSON'));
    assert.ok(progressEvents.some(e => e.phase === 'preflight'));

    // 3) Concurrent chapters (concurrency=4) hitting mid-run timeout must share a single failover promise without N timeout storms
    const chapters = Array.from({ length: 4 }, (_, i) => ({
      index: i,
      startSec: i * 100,
      endSec: (i + 1) * 100,
      segments: [{ start_sec: i * 100, end_sec: i * 100 + 20, text: 'Moment' }],
    }));
    const modelAttempts = [];
    const poolRes = await runChaptersPool({
      chaptersToScan: chapters,
      targetCount: 4,
      isAllBest: false,
      excludedIntervals: [],
      cfg: { concurrency: 4, vision: false },
      hermes: 'hermes',
      dur: 400,
      job: { id: 'conc-switch', preset: 'gaming' },
      discoveryMode: 'fixed',
      minLen: 8,
      maxLen: 40,
      memorySummary: [],
      feedbackNotes: [],
      audioPeaks: [],
      segments: [],
      multimodalProfile: null,
      effectiveReasoning: 'medium',
      effectiveModel: 'slow/model',
      normalize: x => x,
      buildChapterFallback: (ch) => [{ start_sec: ch.startSec + 5, end_sec: ch.startSec + 20, hook: 'Fallback' }],
      invokeWindow: async ({ model }) => {
        modelAttempts.push(model);
        if (model === 'slow/model') {
          await new Promise(r => setTimeout(r, 25));
          const err = new Error('Process timed out after 180s');
          err.isModelAccessError = false;
          throw err;
        }
        return { parsed: [{ start_sec: 10, end_sec: 25, hook: 'Recovered' }], rawResponse: '[]' };
      },
    });
    const slowAttempts = modelAttempts.filter(m => m === 'slow/model').length;
    assert.ok(poolRes.usedModel === null);
    assert.ok(slowAttempts <= 4);
    assert.equal(poolRes.chapterErrors.filter(e => e.includes('switched globally')).length, 1);
  } finally {
    if (prevHermesBin === undefined) delete process.env.HERMES_BIN;
    else process.env.HERMES_BIN = prevHermesBin;
    if (prevHermesMode === undefined) delete process.env.HERMES_MODE;
    else process.env.HERMES_MODE = prevHermesMode;
    db.close();
  }
});

test('Workstream 5 repro: long-VOD all_best caps first batch <=48, stratifies timeline coverage, and compares scoring calibration', async () => {
  const db = createDatabase(':memory:');
  const prevHermesMode = process.env.HERMES_MODE;
  process.env.HERMES_MODE = 'fast';
  try {
    const memory = db.prepare('SELECT * FROM hermes_memory').all();
    // 10-hour synthetic VOD with dense segments across early, middle, and late hours
    const durSec = 36_000;
    const segs = [];
    for (let h = 0; h < 10; h++) {
      for (let k = 0; k < 20; k++) {
        const s = h * 3600 + k * 90 + 10;
        segs.push({ start_sec: s, end_sec: s + 16, text: `Hour ${h} clutch play and huge reaction moment ${k}!` });
      }
    }
    const fastRes = await selectClipsWithHermes({
      job: { id: 'long-vod-guard', preset: 'gaming', discovery_mode: 'all_best', min_score: 40 },
      segments: segs,
      durationSec: durSec,
      memory,
    });
    assert.ok(fastRes.clips.length >= 16 && fastRes.clips.length <= 48, `Expected <=48 first-batch clips, got ${fastRes.clips.length}`);

    // Stratification test: if early hour has 30 slightly higher scores and later hours have strong peaks, ensure multi-hour coverage
    const skewed = [
      ...Array.from({ length: 24 }, (_, i) => ({ start_sec: 60 + i * 70, end_sec: 85 + i * 70, score: 94 - i * 0.05 })),
      { start_sec: 12_000, end_sec: 12_025, score: 86 },
      { start_sec: 22_000, end_sec: 22_025, score: 85 },
      { start_sec: 32_000, end_sec: 32_025, score: 84 },
    ];
    const picked = dedupeRankedWindows(skewed, { count: 16, minGap: 6, durationSec: durSec });
    assert.equal(picked.length, 16);
    assert.ok(picked.some(c => c.start_sec >= 12_000) && picked.some(c => c.start_sec >= 30_000), 'Expected timeline coverage across mid/late hours');

    const ab = compareScoringModels({
      clips: fastRes.clips.map((c, idx) => ({ ...c, base_score: Math.min(95, 86 + (idx % 9)), status: idx % 5 === 0 ? 'approved' : 'pending' })),
      durationSec: durSec,
      memory,
    });
    assert.ok(ab.calibrated.spread >= ab.current.spread, 'Calibrated scoring should reduce high-end compression');
    assert.ok(ab.current.bucketCoverage > 0 && ab.rows.length === fastRes.clips.length);

    // Phase 1 regression assertions:
    // 1) Live normalizeCandidates applies calibrated stretch (spread >= 15) on tight high-score clusters.
    const compressedBatch = normalizeCandidates({
      rawCandidates: Array.from({ length: 12 }, (_, idx) => ({
        start_sec: idx * 120 + 10,
        end_sec: idx * 120 + 28,
        hook: `Highlight number ${idx + 1}`,
        tags: ['clutch_play'],
        base_score: 86 + (idx % 9),
      })),
      durationSec: 2000,
      targetCount: 12,
      segments: [],
      memory,
      preset: 'gaming',
    });
    const scores = compressedBatch.map(c => c.score);
    assert.ok(Math.max(...scores) - Math.min(...scores) >= 15, `Expected spread >= 15, got ${Math.min(...scores)}..${Math.max(...scores)}`);
  } finally {
    if (prevHermesMode === undefined) delete process.env.HERMES_MODE;
    else process.env.HERMES_MODE = prevHermesMode;
    db.close();
  }
});

test('Phase 1 critique chunking preserves >24 candidates and chapters prioritize hotspot density on more-clips', async () => {
  const { critiqueCandidatesWithHermes } = await import('../../server/hermes/prompt.js');
  const candidates = Array.from({ length: 30 }, (_, i) => ({
    start_sec: i * 40,
    end_sec: i * 40 + 20,
    hook: `Hook ${i}`,
    base_score: 80,
    tags: ['clutch_play'],
    thumbnail_concept: `Thumb ${i}`,
    excerpt: 'wow',
    rationale: 'good',
  }));
  const chunkSizes = [];
  const res = await critiqueCandidatesWithHermes({
    hermes: 'hermes',
    candidates,
    durationSec: 1200,
    preset: 'gaming',
    discoveryMode: 'all_best',
    reasoning: 'high',
    model: null,
    invokeCli: async ({ chunk }) => {
      chunkSizes.push(chunk.length);
      return { code: 0, stdout: JSON.stringify(chunk), stderr: '' };
    },
  });
  assert.deepEqual(chunkSizes, [24, 6]);
  assert.equal(res.parsed.length, 30);
  assert.equal(res.parsed[29].thumbnail_concept, 'Thumb 29');

  const scanSequence = [];
  const chs = [
    { index: 0, startSec: 0, endSec: 600, segments: [{ start_sec: 10, end_sec: 20, text: 'ch0' }] },
    { index: 1, startSec: 600, endSec: 1200, segments: [{ start_sec: 610, end_sec: 620, text: 'ch1' }] },
    { index: 2, startSec: 1200, endSec: 1800, segments: [{ start_sec: 1210, end_sec: 1220, text: 'ch2' }] },
  ];
  await runChaptersPool({
    chaptersToScan: chs,
    targetCount: 2,
    isAllBest: false,
    excludedIntervals: [{ start_sec: 5, end_sec: 25 }],
    cfg: { concurrency: 1, vision: false },
    hermes: 'hermes',
    dur: 1800,
    job: { id: 'hotspot-order', preset: 'gaming' },
    discoveryMode: 'fixed',
    minLen: 8,
    maxLen: 40,
    memorySummary: [],
    feedbackNotes: [],
    audioPeaks: [],
    segments: [],
    multimodalProfile: {
      hotspots: [
        { peak_sec: 15, peak_score: 90 },
        { peak_sec: 1250, peak_score: 92 },
        { peak_sec: 650, peak_score: 65 },
      ],
    },
    effectiveReasoning: 'medium',
    effectiveModel: null,
    normalize: x => x,
    buildChapterFallback: () => [],
    invokeWindow: async ({ windowStartSec }) => {
      scanSequence.push(windowStartSec);
      return { parsed: [{ start_sec: windowStartSec + 10, end_sec: windowStartSec + 25, hook: 'H' }], rawResponse: '[]' };
    },
  });
  assert.equal(scanSequence[0], 1200, 'Chapter with strongest unseen hotspot should be scanned before low-hotspot chapter 0');
});

test('Safe-mode omitted without -m, Nous provider inferred from recommended cache, and preflight preserves primary failure', async () => {
  const prevModel = process.env.HERMES_MODEL;
  const prevHome = process.env.HERMES_HOME;
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-nous-'));
  try {
    fs.mkdirSync(path.join(tmpHome, 'cache'), { recursive: true });
    fs.writeFileSync(path.join(tmpHome, 'cache', 'nous_recommended_cache.json'), JSON.stringify({
      'https://portal.nousresearch.com': {
        data: { freeRecommendedModels: [{ modelName: 'upstage/solar-mini-4-5:free' }] },
      },
    }));
    fs.writeFileSync(path.join(tmpHome, 'provider_models_cache.json'), JSON.stringify({
      nvidia: ['nvidia/nemotron-3.5-lightning-30b-a3b'],
    }));
    const cat = loadHermesCapabilitiesCatalog({ env: { HERMES_HOME: tmpHome }, force: true });
    assert.equal(resolveModelProvider('upstage/solar-mini-4-5:free', cat), 'nous');
    assert.equal(resolveModelProvider('nvidia/nemotron-3.5-lightning-30b-a3b', cat), 'nvidia');

    process.env.HERMES_MODEL = 'custom/env-model';
    const defaultArgs = buildHermesCliArgs('medium', null, null);
    assert.ok(!defaultArgs.includes('--safe-mode'), 'CLI default invocation must omit --safe-mode when -m is omitted');
    assert.ok(!defaultArgs.includes('-m'), 'Explicit null fallback must ignore HERMES_MODEL and use CLI profile default');

    const explicitArgs = buildHermesCliArgs('medium', null, 'nvidia/nemotron-3.5-lightning-30b-a3b', 'nvidia');
    assert.ok(explicitArgs.includes('--safe-mode') && explicitArgs.includes('-m'));
    assert.equal(explicitArgs[explicitArgs.indexOf('-m') + 1], 'nvidia/nemotron-3.5-lightning-30b-a3b');
    assert.equal(explicitArgs[explicitArgs.indexOf('--provider') + 1], 'nvidia');

    // Same model == CLI default skips pointless duplicate null fallback and preserves exact failure reason.
    const sameDefaultCalls = [];
    const sameRes = await preflightHermesModel({
      hermes: 'hermes',
      model: 'stealth/tinsel-alpha',
      defaultModel: 'stealth/tinsel-alpha',
      reasoning: 'medium',
      invokePreflight: async ({ model }) => {
        sameDefaultCalls.push(model);
        throw new Error("HTTP 404: Model 'stealth/tinsel-alpha' not found.");
      },
    });
    assert.deepEqual(sameDefaultCalls, ['stealth/tinsel-alpha']);
    assert.equal(sameRes.ok, false);
    assert.ok(sameRes.note.includes('stealth/tinsel-alpha') && sameRes.note.includes('HTTP 404'));

    // Distinct default fallback failing preserves Attempt 1 primary error rather than masking it.
    const bothFail = await preflightHermesModel({
      hermes: 'hermes',
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      defaultModel: 'stealth/tinsel-alpha',
      reasoning: 'medium',
      invokePreflight: async ({ model }) => {
        if (model) throw new Error('Process timed out after 45s');
        throw new Error("HTTP 404: Model 'stealth/tinsel-alpha' not found.");
      },
    });
    assert.equal(bothFail.ok, false);
    assert.ok(bothFail.note.includes('timed out after 45s') && bothFail.note.includes('HTTP 404'));

    const cleaned = cleanHermesError({
      code: 1,
      stderr: 'Session: local-abcdef123456\nsession_id: local-abcdef123456\n',
      stdout: '\x1b[31mModel error: HTTP 404\x1b[0m',
    });
    assert.equal(cleaned, 'Model error: HTTP 404');
  } finally {
    if (prevModel === undefined) delete process.env.HERMES_MODEL;
    else process.env.HERMES_MODEL = prevModel;
    if (prevHome === undefined) delete process.env.HERMES_HOME;
    else process.env.HERMES_HOME = prevHome;
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
