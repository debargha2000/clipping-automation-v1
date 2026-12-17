import path from 'node:path';
import fs from 'node:fs';
import { getConfig } from '../../config.js';
import {
  listFeedbackEntries,
  listHermesMemory,
  recordHermesRun,
  replaceClips,
  updateStage,
} from '../../db/repositories.js';
import { formatCreatorContextNote, updateCreatorProfileFromJob } from '../../hermes/creator-profile.js';
import { selectClipsWithHermes } from '../../hermes/cli.js';
import { removeFileSafeSync } from '../../infra/process.js';
import { logger } from '../../infra/logger.js';
import { deduplicateClips } from '../perceptual-hash.js';
import { formatEta } from '../progress.js';
import { resolveMultimodalSignalsForJob } from './signal-cache.js';

export async function executeScoreStage({ db, jobId, jobDir, job, segments, audioPeaks: prevPeaks, resume, checkAbort, registerChild }) {
  updateStage(db, jobId, 'score', { progress: 6, note: 'Computing multimodal excitement curve & hotspots…' });
  const resolved = await resolveMultimodalSignalsForJob({ job, jobDir, segments, onChild: registerChild });
  const audioPeaks = prevPeaks.length > 0 ? prevPeaks : resolved.audioPeaks;
  const profile = resolved.multimodalProfile;

  const scoreStartAt = Date.now();
  let latestScoreInfo = { phase: 'preflight', chapter: 1, completed: 0, totalChapters: 1, collectedCount: 0, critique: false };
  const emitScoreNote = () => {
    const elapsedSec = Math.max(1, (Date.now() - scoreStartAt) / 1000);
    const comp = Number(latestScoreInfo.completed || 0);
    const totalCh = Math.max(1, Number(latestScoreInfo.totalChapters || 1));
    const pct = latestScoreInfo.critique ? 94 : latestScoreInfo.phase === 'preflight' ? 10 : 14 + Math.round((comp / totalCh) * 78);
    const etaTxt = !latestScoreInfo.critique && comp > 0 && comp < totalCh ? ` · ETA ${formatEta(((totalCh - comp) / comp) * elapsedSec)}` : '';
    const modelTag = latestScoreInfo.attemptModel ? ` [${latestScoreInfo.attemptModel}]` : '';
    const note = latestScoreInfo.critique
      ? `Running 2nd-pass critique on ${latestScoreInfo.collectedCount} candidate(s) · elapsed ${formatEta(elapsedSec)}…`
      : latestScoreInfo.phase === 'preflight'
        ? `Preflighting Hermes model${modelTag} · elapsed ${formatEta(elapsedSec)}…`
        : `Scoring chapter ${latestScoreInfo.chapter}/${totalCh}${modelTag} (${comp}/${totalCh} done · ${latestScoreInfo.collectedCount} kept · elapsed ${formatEta(elapsedSec)}${etaTxt})…`;
    updateStage(db, jobId, 'score', { progress: pct, note });
  };

  emitScoreNote();
  const creatorProfile = updateCreatorProfileFromJob(db, { job, segments });
  const creatorNote = formatCreatorContextNote(creatorProfile);
  const scoreTimer = setInterval(emitScoreNote, 2000);
  let scoringResult;
  try {
    scoringResult = await selectClipsWithHermes({
      job,
      segments,
      durationSec: job.duration_sec,
      memory: listHermesMemory(db),
      recentFeedback: [
        ...listFeedbackEntries(db, 20),
        ...(creatorNote ? [{ notes: creatorNote, decision: 'profile' }] : []),
      ],
      audioPeaks,
      multimodalProfile: profile,
      chapters: resolved.chapters || [],
      checkpointPath: resume ? path.join(jobDir, 'score_checkpoints.json') : null,
      shouldAbort: checkAbort,
      onChild: registerChild,
      onProgress: info => { latestScoreInfo = info; emitScoreNote(); },
    });
  } finally {
    clearInterval(scoreTimer);
  }

  if (checkAbort()) throw new Error('Aborted');
  removeFileSafeSync(path.join(jobDir, 'score_checkpoints.json'));
  let finalClips = scoringResult.clips;
  if (getConfig().media.phashDedupe && finalClips.length > 1 && job.source_path && fs.existsSync(job.source_path)) {
    try {
      const deduped = await deduplicateClips(finalClips, job.source_path, 10);
      if (deduped.length < finalClips.length) {
        logger.info('score', `pHash dedupe removed ${finalClips.length - deduped.length} visually duplicate clip(s)`, { jobId });
        finalClips = deduped;
      }
    } catch (err) {
      logger.warn('score', 'pHash deduplication skipped', { err });
    }
  }
  recordHermesRun(db, {
    jobId,
    mode: scoringResult.mode,
    model: scoringResult.model,
    promptSummary: scoringResult.promptSummary,
    rawResponse: scoringResult.rawResponse,
    durationMs: scoringResult.durationMs,
    error: scoringResult.error,
  });
  replaceClips(db, jobId, finalClips);

  return scoringResult.mode === 'hermes_cli'
    ? `Hermes CLI (${scoringResult.model}) selected ${finalClips.length} peak clip(s) from ${profile.hotspots.length} hotspots in ${(scoringResult.durationMs / 1000).toFixed(1)}s.${scoringResult.error ? ` (${scoringResult.error})` : ''}`
    : `Heuristic multimodal scorer picked ${finalClips.length} peak clip(s) (${scoringResult.error || 'Hermes CLI unavailable'}).`;
}
