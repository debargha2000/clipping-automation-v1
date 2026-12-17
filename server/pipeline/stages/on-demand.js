import path from 'node:path';
import {
  appendClips,
  getJobBundle,
  listFeedbackEntries,
  listHermesMemory,
  nextBatchIndex,
  recordHermesRun,
} from '../../db/repositories.js';
import { selectClipsWithHermes } from '../../hermes/cli.js';
import { ensureDataDirs } from '../../paths.js';
import { prepareClipSubtitles } from '../media.js';
import { isJobActive } from '../queue.js';
import { resolveMultimodalSignalsForJob } from './signal-cache.js';

export async function generateMoreClipsBatch(db, jobId, { count = 8, mode = 'fixed', minScore = null } = {}) {
  if (isJobActive(jobId)) {
    throw new Error('Job is currently processing. Wait for the active pipeline to finish before generating another batch.');
  }
  const bundle = getJobBundle(db, jobId, { includeRuns: false });
  if (!bundle) throw new Error('Job not found');
  const { job, clips: existingClips, transcript } = bundle;
  if (!transcript || transcript.length === 0) throw new Error('Job has no transcript yet. Run or retry transcription first.');
  const dur = Number(job.duration_sec || 0);
  if (!Number.isFinite(dur) || dur <= 0) throw new Error('Job duration is missing. Run or retry ingest first.');

  const { jobsDir } = ensureDataDirs();
  const jobDir = path.join(jobsDir, jobId);
  const { audioPeaks, multimodalProfile } = await resolveMultimodalSignalsForJob({ job, jobDir, segments: transcript });
  const excludedIntervals = existingClips.map(c => ({ start_sec: Number(c.start_sec), end_sec: Number(c.end_sec) }));
  const effectiveJob = minScore != null ? { ...job, min_score: minScore } : job;

  const scoringResult = await selectClipsWithHermes({
    job: effectiveJob,
    segments: transcript,
    durationSec: dur,
    memory: listHermesMemory(db),
    recentFeedback: listFeedbackEntries(db, 20),
    audioPeaks,
    multimodalProfile,
    excludedIntervals,
    targetCountOverride: mode === 'all_best' ? null : Math.max(1, Math.min(200, Number(count) || 8)),
    discoveryModeOverride: mode === 'all_best' ? 'all_best' : 'fixed',
  });

  recordHermesRun(db, {
    jobId,
    mode: scoringResult.mode,
    model: scoringResult.model,
    promptSummary: scoringResult.promptSummary,
    rawResponse: scoringResult.rawResponse,
    durationMs: scoringResult.durationMs,
    error: scoringResult.error,
  });

  if (!scoringResult.clips || scoringResult.clips.length === 0) {
    return { batch_index: null, clips: [], exhausted: true, mode: scoringResult.mode };
  }

  const batchIndex = nextBatchIndex(db, jobId);
  const inserted = appendClips(db, jobId, scoringResult.clips, batchIndex);
  prepareClipSubtitles(db, jobId, inserted, transcript, {
    subtitleStyle: job.subtitle_style || 'karaoke',
    showHookBanner: job.show_hook_banner !== false,
  });

  return {
    batch_index: batchIndex,
    clips: getJobBundle(db, jobId, { includeTranscript: false, includeRuns: false }).clips.filter(c => c.batch_index === batchIndex),
    exhausted: false,
    mode: scoringResult.mode,
  };
}
