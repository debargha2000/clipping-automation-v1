import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getConfig } from '../config.js';
import { generateKeyframeGrid } from '../pipeline/signals.js';
import { resolveBinaries } from '../paths.js';
import { normalizeCandidates, selectClipsHeuristicFallback } from './heuristics.js';
import { getCachedHermesProbe } from './probe.js';
import { critiqueCandidatesWithHermes, formatChapterHotspots, invokeHermesWindow } from './prompt.js';
import { buildTranscriptPreviewForHermes, chunkTranscriptIntoChapters } from './transcript.js';

function chapterTargetCount(ch, chaptersLen, targetCount, isAllBest) {
  if (chaptersLen === 1) return targetCount;
  const chDur = Math.max(2, ch.endSec - ch.startSec);
  return isAllBest
    ? Math.max(4, Math.min(12, Math.ceil(chDur / 45)))
    : Math.max(2, Math.min(12, Math.ceil(targetCount / chaptersLen) + 2));
}

export async function selectClipsWithHermes({
  job,
  segments,
  durationSec,
  memory,
  recentFeedback = [],
  audioPeaks = [],
  multimodalProfile = null,
  excludedIntervals = [],
  targetCountOverride = null,
  discoveryModeOverride = null,
  reasoningOverride = null,
  onChild = null,
  onProgress = null,
}) {
  const { hermes } = resolveBinaries();
  const cfg = getConfig().hermes;
  const dur = Math.max(2, Number(durationSec) || 30);
  const discoveryMode = discoveryModeOverride || job.discovery_mode || 'fixed';
  const isAllBest = discoveryMode === 'all_best';
  const minScore = isAllBest ? Math.max(0, Math.min(95, Number(job.min_score ?? 55))) : 0;
  const allowNearDuplicates = !isAllBest && excludedIntervals.length === 0;
  const allowSparseBackfill = !isAllBest;

  const targetCount = targetCountOverride != null
    ? Math.max(1, Math.min(200, Number(targetCountOverride)))
    : isAllBest
      ? Math.max(8, Math.min(200, Math.ceil(dur / 25)))
      : Math.max(1, Math.min(200, Number(job.target_count) || 4));

  const divisor = Math.max(2, Math.min(targetCount, Math.floor(dur / 4) || 2));
  const minLen = Math.min(dur, dur < 30 ? Math.max(3, Math.floor(dur / divisor)) : 10);
  const maxLen = (!isAllBest && targetCount > 1 && dur < 45)
    ? Math.max(minLen + 1, Math.min(58, Math.floor((dur * 0.85) / Math.min(targetCount, 2))))
    : Math.min(58, dur);

  const normalize = (rawCandidates, overrides = {}) =>
    normalizeCandidates({
      rawCandidates,
      durationSec: dur,
      targetCount,
      segments,
      memory,
      preset: job.preset,
      excludedIntervals,
      minScore,
      allowNearDuplicates,
      multimodalProfile,
      maxLenOverride: maxLen,
      ...overrides,
    });

  const chapters = (isAllBest || targetCount > 12)
    ? chunkTranscriptIntoChapters(segments, dur, { chapterSec: 720, overlapSec: 45 })
    : [{ index: 0, startSec: 0, endSec: dur, segments }];

  const buildChapterFallback = (ch, chTarget, chExcluded) =>
    selectClipsHeuristicFallback({
      segments,
      durationSec: dur,
      preset: job.preset,
      targetCount: chTarget,
      memory,
      audioPeaks,
      excludedIntervals: chExcluded,
      allowNearDuplicates,
      allowSparseBackfill,
      multimodalProfile,
      windowStartSec: ch.startSec,
      windowEndSec: ch.endSec,
    });

  if (!hermes) {
    const runningExcluded = [...excludedIntervals];
    const allRaw = [];
    for (const ch of chapters) {
      const chTarget = chapterTargetCount(ch, chapters.length, targetCount, isAllBest);
      const chCands = buildChapterFallback(ch, chTarget, runningExcluded);
      allRaw.push(...chCands);
      runningExcluded.push(...chCands);
    }
    const clips = normalize(allRaw);
    return {
      clips,
      mode: 'heuristic_fallback',
      model: null,
      promptSummary: `mode=${discoveryMode}, heuristic fallback (no hermes binary)`,
      rawResponse: null,
      durationMs: 0,
      error: 'Hermes CLI binary not found',
    };
  }

  const memorySummary = memory
    .map(m => ({ tag: m.tag, weight: Number(m.weight), samples: Number(m.sample_size), lift_pct: Number(m.observed_lift) }))
    .sort((a, b) => b.weight - a.weight);

  const feedbackNotes = recentFeedback.slice(0, 10).map(f => ({
    decision: f.decision,
    rating: f.viewer_rating,
    retention_pct: f.retention_pct,
    views: f.views,
    tags: f.tags_snapshot,
    notes: f.notes,
  }));

  const startedAt = Date.now();
  const runningExcluded = [...excludedIntervals];
  const allRaw = [];
  const rawResponses = [];
  const chapterErrors = [];
  let hermesChaptersSucceeded = 0;
  const effectiveReasoning = String(reasoningOverride || job.hermes_reasoning || cfg.reasoning || 'medium').trim();

  for (const ch of chapters) {
    const chTarget = chapterTargetCount(ch, chapters.length, targetCount, isAllBest);
    const chPeaks = audioPeaks.filter(p => p >= ch.startSec && p <= ch.endSec);
    const chPreview = buildTranscriptPreviewForHermes(ch.segments, chPeaks, 150, multimodalProfile);
    const chHotspots = formatChapterHotspots(multimodalProfile, segments, ch.startSec, ch.endSec);

    onProgress?.({
      chapter: ch.index + 1,
      totalChapters: chapters.length,
      startSec: ch.startSec,
      endSec: ch.endSec,
      collectedCount: allRaw.length,
    });

    let gridPath = null;
    if (cfg.vision && job.source_path && chHotspots.length > 0) {
      const tmpGrid = path.join(os.tmpdir(), `clipsmith-grid-${job.id || 'job'}-${ch.index}.jpg`);
      gridPath = await generateKeyframeGrid(job.source_path, chHotspots.map(h => h.peak_sec), tmpGrid, { onChild });
    }

    try {
      const chRes = await invokeHermesWindow({
        hermes,
        dur,
        windowStartSec: ch.startSec,
        windowEndSec: ch.endSec,
        preset: job.preset,
        discoveryMode,
        targetCount: chTarget,
        minLen,
        maxLen,
        memorySummary,
        feedbackNotes,
        audioPeaks: chPeaks.length > 0 ? chPeaks : audioPeaks,
        transcriptPreview: chPreview,
        chapterHotspots: chHotspots,
        excludedIntervals: runningExcluded,
        reasoning: effectiveReasoning,
        imagePath: gridPath,
        onChild,
      });
      rawResponses.push(chRes.rawResponse);

      if (isAllBest && chRes.parsed.length === 0) {
        hermesChaptersSucceeded++;
        continue;
      }

      const chNormalized = normalize(chRes.parsed, {
        targetCount: chTarget,
        excludedIntervals: runningExcluded,
        minScore: 0,
        allowNearDuplicates: false,
      });
      if (!isAllBest && chNormalized.length === 0) {
        throw new Error(`Chapter ${ch.index + 1} returned zero valid non-overlapping clips`);
      }
      hermesChaptersSucceeded++;
      allRaw.push(...chNormalized);
      runningExcluded.push(...chNormalized);
    } catch (err) {
      chapterErrors.push(err.message);
      const fallbackCands = buildChapterFallback(ch, chTarget, runningExcluded);
      allRaw.push(...fallbackCands);
      runningExcluded.push(...fallbackCands);
    } finally {
      if (gridPath) {
        try { fs.unlinkSync(gridPath); } catch {}
      }
    }

    if (!isAllBest && allRaw.length >= targetCount && excludedIntervals.length > 0) break;
  }

  let clips = normalize(allRaw);

  if (effectiveReasoning === 'high' && hermesChaptersSucceeded > 0 && clips.length > 0) {
    try {
      const crit = await critiqueCandidatesWithHermes({
        hermes,
        candidates: clips,
        durationSec: dur,
        preset: job.preset,
        discoveryMode,
        reasoning: effectiveReasoning,
        onChild,
      });
      if (crit?.parsed) {
        rawResponses.push(crit.rawResponse);
        const refined = normalize(crit.parsed);
        if (refined.length > 0 || isAllBest) {
          clips = refined;
        }
      }
    } catch {
      // Non-fatal: keep validated first-pass candidates.
    }
  }

  if (!isAllBest && clips.length < targetCount) {
    const padExcluded = [...excludedIntervals, ...clips];
    const extra = normalize(
      selectClipsHeuristicFallback({
        segments,
        durationSec: dur,
        preset: job.preset,
        targetCount: targetCount - clips.length,
        memory,
        audioPeaks,
        excludedIntervals: padExcluded,
        allowNearDuplicates,
        allowSparseBackfill,
        multimodalProfile,
      }),
      { targetCount: targetCount - clips.length, excludedIntervals: padExcluded, minScore: 0 }
    );
    for (const e of extra) {
      if (clips.length >= targetCount) break;
      clips.push(e);
    }
  }

  const durationMs = Date.now() - startedAt;
  const usedHermes = hermesChaptersSucceeded > 0;
  return {
    clips,
    mode: usedHermes ? 'hermes_cli' : 'heuristic_fallback',
    model: usedHermes ? (cfg.model || getCachedHermesProbe()?.model || 'configured default') : null,
    promptSummary: `mode=${discoveryMode}, preset=${job.preset}, chapters=${chapters.length}, hotspots=${multimodalProfile?.hotspots?.length || 0}, target=${targetCount}, dur=${dur.toFixed(1)}s`,
    rawResponse: rawResponses.join('\n---\n').slice(0, 4000) || null,
    durationMs,
    error: usedHermes ? (chapterErrors[0] || null) : (chapterErrors[0] || 'Hermes returned zero valid clips'),
  };
}
