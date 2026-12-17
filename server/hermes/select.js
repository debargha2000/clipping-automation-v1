import { getConfig } from '../config.js';
import { resolveBinaries } from '../paths.js';
import { resolveModelReasoningCaps } from './capabilities.js';
import { chapterTargetCount, runChaptersPool } from './chapters.js';
import { buildEpisodicClips } from './episodic.js';
import { normalizeCandidates, selectClipsHeuristicFallback } from './heuristics.js';
import { preflightHermesModel } from './preflight.js';
import { getCachedHermesProbe, probeHermesCli } from './probe.js';
import { critiqueCandidatesWithHermes } from './prompt.js';
import { rerankCandidates } from './rerank.js';
import { chunkTranscriptIntoChapters, computeClipWindowBounds } from './transcript.js';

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
  chapters: sourceChapters = [],
  checkpointPath = null,
  shouldAbort = null,
  onChild = null,
  onProgress = null,
  invokePreflight = null,
  invokeWindow = undefined,
}) {
  const { hermes } = resolveBinaries();
  const cfg = getConfig().hermes;
  const discoveryMode = discoveryModeOverride || job.discovery_mode || 'fixed';
  const isAllBest = discoveryMode === 'all_best';
  const minScore = isAllBest ? Math.max(0, Math.min(95, Number(job.min_score ?? 55))) : 0;
  const allowNearDuplicates = !isAllBest && excludedIntervals.length === 0;
  const allowSparseBackfill = !isAllBest;
  const requestedCount = targetCountOverride != null
    ? Math.max(1, Math.min(200, Number(targetCountOverride)))
    : isAllBest
      ? Math.max(8, Math.min(48, Math.ceil((Math.max(2, Number(durationSec) || 30)) / 45)))
      : Math.max(1, Math.min(200, Number(job.target_count) || 4));
  const { dur, count: targetCount, minLen, maxLen } = computeClipWindowBounds({ durationSec, targetCount: requestedCount, isAllBest });
  const normalize = (rawCandidates, overrides = {}) => normalizeCandidates({
    rawCandidates, durationSec: dur, targetCount, segments, memory, preset: job.preset,
    excludedIntervals, minScore, allowNearDuplicates, multimodalProfile, maxLenOverride: maxLen, ...overrides,
  });
  const chapters = (isAllBest || targetCount > 12)
    ? chunkTranscriptIntoChapters(segments, dur, { chapterSec: 1200, overlapSec: 45 })
    : [{ index: 0, startSec: 0, endSec: dur, segments }];
  const buildChapterFallback = (ch, chTarget, chExcluded) => selectClipsHeuristicFallback({
    segments, durationSec: dur, preset: job.preset, targetCount: chTarget, memory, audioPeaks,
    excludedIntervals: chExcluded, allowNearDuplicates, allowSparseBackfill, multimodalProfile,
    windowStartSec: ch.startSec, windowEndSec: ch.endSec,
  });

  const startedAt = Date.now();
  if (discoveryMode === 'episodic') {
    const epClips = buildEpisodicClips({ segments, chapters: sourceChapters, durationSec: dur, preset: job.preset, memory });
    return {
      clips: epClips,
      mode: sourceChapters.length >= 2 ? 'episodic_chapters' : 'episodic_segments',
      model: null,
      promptSummary: `mode=episodic, chapters=${sourceChapters.length}, episodes=${epClips.length}, dur=${dur.toFixed(1)}s`,
      rawResponse: null,
      durationMs: Date.now() - startedAt,
      error: null,
    };
  }
  const buildFallbackResult = (chapterList, promptSummary, error, durationMs = 0) => {
    const runningExcluded = [...excludedIntervals];
    const allRaw = [];
    for (const ch of chapterList) {
      const chCands = buildChapterFallback(ch, chapterTargetCount(ch, chapterList.length, targetCount, isAllBest), runningExcluded);
      allRaw.push(...chCands);
      runningExcluded.push(...chCands);
    }
    return { clips: normalize(allRaw), mode: 'heuristic_fallback', model: null, promptSummary, rawResponse: null, durationMs, error };
  };

  if (!hermes || cfg.mode === 'fast') {
    return buildFallbackResult(
      chapters,
      !hermes ? `mode=${discoveryMode}, heuristic fallback (no hermes binary)` : `mode=${discoveryMode}, fast multimodal scorer (HERMES_MODE=fast)`,
      hermes ? null : 'Hermes CLI binary not found'
    );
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

  const shouldWaitForProbe = !job.hermes_model && !cfg.model && !invokePreflight && !invokeWindow;
  const cachedProbe = getCachedHermesProbe();
  const probeInfo = shouldWaitForProbe && !cachedProbe?.model
    ? await probeHermesCli({ wait: true })
    : cachedProbe;
  const defaultModel = String(cfg.model || probeInfo?.model || '').trim() || null;
  const effectiveModel = String(job.hermes_model || cfg.model || probeInfo?.model || '').trim() || null;
  const effectiveReasoning = String(reasoningOverride || job.hermes_reasoning || cfg.reasoning || 'medium').trim().toLowerCase();
  const modelCaps = resolveModelReasoningCaps(effectiveModel);

  let chaptersToScan = chapters;
  if (isAllBest && chapters.length >= 3 && multimodalProfile?.hotspots?.length > 0) {
    const activeOnly = chapters.filter(ch =>
      multimodalProfile.hotspots.some(
        h => h.peak_sec >= ch.startSec && h.peak_sec <= ch.endSec && h.signal_count >= 1
      )
    );
    if (activeOnly.length > 0) chaptersToScan = activeOnly;
  }

  onProgress?.({
    phase: 'preflight',
    chapter: 1,
    completed: 0,
    totalChapters: chaptersToScan.length,
    attemptModel: effectiveModel,
    collectedCount: 0,
  });
  const preflight = await preflightHermesModel({
    hermes,
    model: effectiveModel,
    defaultModel,
    reasoning: effectiveReasoning,
    onChild,
    invokePreflight,
  });
  if (!preflight.ok) {
    return buildFallbackResult(
      chaptersToScan,
      `mode=${discoveryMode}, preset=${job.preset}, preflight fallback (${preflight.classification?.kind || 'error'})`,
      preflight.note,
      Date.now() - startedAt
    );
  }

  const { allRaw, rawResponses, chapterErrors, hermesChaptersSucceeded, usedModel } = await runChaptersPool({
    chaptersToScan,
    targetCount,
    isAllBest,
    excludedIntervals,
    allowNearDuplicates,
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
    effectiveModel: preflight.usedModel,
    normalize,
    buildChapterFallback,
    checkpointPath,
    shouldAbort,
    onChild,
    onProgress,
    ...(invokeWindow ? { invokeWindow } : {}),
  });

  let clips = normalize(allRaw);

  // Run 2nd-pass critique on deep tiers (`high`, `xhigh`, `ultra`, or non-mandatory `max`).
  const isDeepTier = ['high', 'xhigh', 'ultra'].includes(effectiveReasoning) ||
    (effectiveReasoning === 'max' && (!modelCaps.mandatory || modelCaps.supportedEfforts.length > 1));
  if (isDeepTier && hermesChaptersSucceeded > 0 && clips.length > 0) {
    onProgress?.({ critique: true, completed: chaptersToScan.length, totalChapters: chaptersToScan.length, collectedCount: clips.length });
    try {
      const crit = await critiqueCandidatesWithHermes({
        hermes,
        candidates: clips,
        durationSec: dur,
        preset: job.preset,
        discoveryMode,
        reasoning: effectiveReasoning,
        model: usedModel,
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

  if (job?.rerank_enabled && clips.length > 1) {
    clips = await rerankCandidates({ candidates: clips, targetCount, hermes, model: usedModel, reasoning: 'low', onChild }).catch(() => clips);
  }

  const durationMs = Date.now() - startedAt;
  const usedHermes = hermesChaptersSucceeded > 0;
  const mergedErrors = [...(preflight.note ? [preflight.note] : []), ...chapterErrors];
  const resolvedModelName = usedModel || getCachedHermesProbe()?.model || preflight.usedModel || 'configured default';
  return {
    clips,
    mode: usedHermes ? 'hermes_cli' : 'heuristic_fallback',
    model: usedHermes ? resolvedModelName : null,
    promptSummary: `mode=${discoveryMode}, preset=${job.preset}, chapters=${chapters.length}, hotspots=${multimodalProfile?.hotspots?.length || 0}, target=${targetCount}, dur=${dur.toFixed(1)}s`,
    rawResponse: rawResponses.join('\n---\n').slice(0, 4000) || null,
    durationMs,
    error: usedHermes ? (mergedErrors[0] || null) : (mergedErrors[0] || 'Hermes returned zero valid clips'),
  };
}
