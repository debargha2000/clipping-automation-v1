import os from 'node:os';
import path from 'node:path';
import { readJsonSafe, removeFileSafeSync, writeFileAtomicSync } from '../infra/process.js';
import { generateKeyframeGrid } from '../pipeline/signals.js';
import { resolveModelProvider } from './capabilities.js';
import { classifyHermesFailure } from './preflight.js';
import { formatChapterHotspots, invokeHermesWindow } from './prompt.js';
import { buildTranscriptPreviewForHermes } from './transcript.js';

export function chapterTargetCount(ch, chaptersLen, targetCount, isAllBest) {
  if (chaptersLen === 1) return targetCount;
  const chDur = Math.max(2, ch.endSec - ch.startSec);
  return isAllBest
    ? Math.max(4, Math.min(12, Math.ceil(chDur / 45)))
    : Math.max(2, Math.min(12, Math.ceil(targetCount / chaptersLen) + 2));
}

export async function runChaptersPool({
  chaptersToScan,
  targetCount,
  isAllBest,
  excludedIntervals,
  allowNearDuplicates = false,
  cfg,
  hermes,
  dur,
  job,
  discoveryMode,
  minLen,
  maxLen,
  memorySummary,
  feedbackNotes,
  audioPeaks,
  segments,
  multimodalProfile,
  effectiveReasoning,
  effectiveModel = null,
  normalize,
  buildChapterFallback,
  checkpointPath = null,
  shouldAbort = null,
  onChild = null,
  onProgress = null,
  invokeWindow = invokeHermesWindow,
}) {
  const runningExcluded = [...excludedIntervals];
  const rawResponses = [];
  const chapterErrors = [];
  let hermesChaptersSucceeded = 0;

  const concurrency = resolveModelProvider(effectiveModel)
    ? Math.max(1, Math.min(chaptersToScan.length, cfg.concurrency || 2, 3))
    : Math.max(1, Math.min(chaptersToScan.length, cfg.concurrency || 4));
  const perChapterCands = new Array(chaptersToScan.length).fill(null).map(() => []);
  const sigKey = `${job.id || 'job'}:${effectiveModel || 'default'}:${effectiveReasoning}:${discoveryMode}:${targetCount}:${chaptersToScan.length}:${job.preset}`;
  const doneSlots = new Set();
  const ckptData = { key: sigKey, chapters: {} };

  const saved = checkpointPath ? readJsonSafe(checkpointPath, null) : null;
  if (saved?.key === sigKey && saved?.chapters) {
    ckptData.chapters = saved.chapters;
    for (let i = 0; i < chaptersToScan.length; i++) {
      const entry = saved.chapters[String(chaptersToScan[i].index)];
      if (Array.isArray(entry)) {
        perChapterCands[i] = entry;
        doneSlots.add(i);
        hermesChaptersSucceeded++;
      }
    }
  }

  // Order chapter scan so "more-clips" queries prioritize highest unseen hotspot density across the entire VOD.
  const scanOrder = chaptersToScan.map((_, idx) => idx);
  if (!isAllBest && excludedIntervals.length > 0 && scanOrder.length > 1) {
    const hotspotScoreForChapter = ch => {
      const hs = (multimodalProfile?.hotspots || []).filter(
        h => h.peak_sec >= ch.startSec && h.peak_sec <= ch.endSec &&
          !excludedIntervals.some(ex => h.peak_sec >= Number(ex.start_sec) - 4 && h.peak_sec <= Number(ex.end_sec) + 4)
      );
      return hs.reduce((best, h) => Math.max(best, Number(h.peak_score || 0)), 0) + hs.length * 5;
    };
    scanOrder.sort((a, b) => hotspotScoreForChapter(chaptersToScan[b]) - hotspotScoreForChapter(chaptersToScan[a]) || a - b);
  }

  let nextIdx = 0;
  let completedCount = doneSlots.size;
  let activeModel = effectiveModel;
  let switchedToDefault = false;
  let switchPromise = null;
  let globalDefaultFailed = false;
  const saveCheckpoint = () => {
    if (!checkpointPath) return;
    try { writeFileAtomicSync(checkpointPath, JSON.stringify(ckptData)); } catch {}
  };

  async function switchModelOnce(failedModel, err) {
    if (!failedModel) return false;
    const cls = classifyHermesFailure(err);
    if (!cls.shouldSwitchToDefault && !err?.isModelAccessError) return false;
    if (switchPromise) return switchPromise;
    switchPromise = (async () => {
      if (switchedToDefault) return false;
      switchedToDefault = true;
      activeModel = null;
      chapterErrors.push(
        `Model "${failedModel}" [${cls.label}] (${cls.message.slice(0, 140)}) — switched globally to CLI default Hermes model.`
      );
      onProgress?.({
        phase: 'fallback',
        chapter: Math.max(1, completedCount),
        completed: completedCount,
        totalChapters: chaptersToScan.length,
        attemptModel: null,
        collectedCount: perChapterCands.reduce((s, arr) => s + arr.length, 0),
      });
      return true;
    })();
    return switchPromise;
  }

  async function processChapter(slotIdx) {
    if (shouldAbort?.() || doneSlots.has(slotIdx)) return;
    const ch = chaptersToScan[slotIdx];
    if (globalDefaultFailed) {
      perChapterCands[slotIdx] = buildChapterFallback(ch, chapterTargetCount(ch, chaptersToScan.length, targetCount, isAllBest), runningExcluded);
      return;
    }
    const chTarget = chapterTargetCount(ch, chaptersToScan.length, targetCount, isAllBest);
    const chPeaks = audioPeaks.filter(p => p >= ch.startSec && p <= ch.endSec);
    const chPreview = buildTranscriptPreviewForHermes(ch.segments, chPeaks, 65, multimodalProfile);
    const chHotspots = formatChapterHotspots(multimodalProfile, segments, ch.startSec, ch.endSec);

    onProgress?.({
      phase: 'chapter',
      chapter: slotIdx + 1,
      completed: completedCount,
      totalChapters: chaptersToScan.length,
      startSec: ch.startSec,
      endSec: ch.endSec,
      attemptModel: activeModel,
      collectedCount: perChapterCands.reduce((s, arr) => s + arr.length, 0),
    });

    let gridPath = null;
    if (cfg.vision && job.source_path && chHotspots.length > 0) {
      const tmpGrid = path.join(os.tmpdir(), `clipsmith-grid-${job.id || 'job'}-${ch.index}.jpg`);
      gridPath = await generateKeyframeGrid(job.source_path, chHotspots.map(h => h.peak_sec), tmpGrid, { onChild });
    }

    const runAttempt = async (modelToUse, imgPath) => {
      const chRes = await invokeWindow({
        hermes, dur, windowStartSec: ch.startSec, windowEndSec: ch.endSec, preset: job.preset,
        discoveryMode, targetCount: chTarget, minLen, maxLen, memorySummary, feedbackNotes,
        audioPeaks: chPeaks.length > 0 ? chPeaks : audioPeaks, transcriptPreview: chPreview,
        chapterHotspots: chHotspots, excludedIntervals: runningExcluded,
        reasoning: effectiveReasoning, model: modelToUse, imagePath: imgPath, onChild,
      });
      if (chRes.rawResponse) rawResponses.push(chRes.rawResponse);
      if (isAllBest && chRes.parsed.length === 0) {
        hermesChaptersSucceeded++;
        return;
      }
      const chNormalized = normalize(chRes.parsed, {
        targetCount: chTarget,
        excludedIntervals: runningExcluded,
        minScore: 0,
        allowNearDuplicates: chaptersToScan.length === 1 ? allowNearDuplicates : false,
      });
      if (!isAllBest && chNormalized.length === 0) {
        throw new Error(`Chapter ${ch.index + 1} returned zero valid non-overlapping clips`);
      }
      hermesChaptersSucceeded++;
      perChapterCands[slotIdx] = chNormalized;
      runningExcluded.push(...chNormalized);
      ckptData.chapters[String(ch.index)] = chNormalized;
      saveCheckpoint();
    };

    const attemptModel = activeModel;
    try {
      await runAttempt(attemptModel, gridPath);
    } catch (err) {
      if (shouldAbort?.()) throw err;
      if (err?.rawOutput) rawResponses.push(String(err.rawOutput).slice(0, 1500));
      const cls = classifyHermesFailure(err);
      if (attemptModel && (cls.shouldSwitchToDefault || err?.isModelAccessError)) {
        await switchModelOnce(attemptModel, err);
        try {
          await runAttempt(null, null);
          return;
        } catch (retryErr) {
          if (shouldAbort?.()) throw retryErr;
          if (retryErr?.rawOutput) rawResponses.push(String(retryErr.rawOutput).slice(0, 1500));
          const rCls = classifyHermesFailure(retryErr);
          if (rCls.kind === 'timeout' || rCls.kind === 'model_unavailable') globalDefaultFailed = true;
          chapterErrors.push(`[${rCls.label}] ${retryErr.message}`);
          perChapterCands[slotIdx] = buildChapterFallback(ch, chTarget, runningExcluded);
        }
      } else {
        if (!attemptModel && (cls.kind === 'timeout' || cls.kind === 'model_unavailable')) {
          globalDefaultFailed = true;
        }
        chapterErrors.push(`[${cls.label}] ${err.message}`);
        perChapterCands[slotIdx] = buildChapterFallback(ch, chTarget, runningExcluded);
      }
    } finally {
      removeFileSafeSync(gridPath);
      if (!shouldAbort?.()) completedCount++;
      onProgress?.({
        chapter: Math.min(chaptersToScan.length, completedCount),
        completed: completedCount,
        totalChapters: chaptersToScan.length,
        startSec: ch.startSec,
        endSec: ch.endSec,
        collectedCount: perChapterCands.reduce((s, arr) => s + arr.length, 0),
      });
    }
  }

  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (nextIdx < scanOrder.length) {
        if (shouldAbort?.()) break;
        const idx = scanOrder[nextIdx++];
        if (doneSlots.has(idx)) continue;
        if (!isAllBest && excludedIntervals.length > 0 && perChapterCands.reduce((s, a) => s + a.length, 0) >= targetCount) {
          break;
        }
        await processChapter(idx);
      }
    })
  );
  if (shouldAbort?.()) throw new Error('Paused by user');

  return {
    allRaw: perChapterCands.flat(),
    rawResponses,
    chapterErrors,
    hermesChaptersSucceeded,
    usedModel: activeModel,
  };
}
