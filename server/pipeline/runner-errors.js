import { getJobBundle, updateJob, updateStage } from '../db/repositories.js';

export function persistUnexpectedPipelineFailure(db, jobId, error, active = {}) {
  const bundle = getJobBundle(db, jobId, { includeClips: false, includeTranscript: false, includeRuns: false });
  if (!bundle || ['done', 'failed', 'cancelled', 'paused'].includes(bundle.job.status)) return false;
  const stage = bundle.stages.find(item => item.status === 'running')
    || bundle.stages.find(item => item.status === 'queued');
  const key = stage?.key || bundle.job.current_stage || 'unknown';
  const cancelled = Boolean(active.cancelled);
  const paused = Boolean(active.pauseRequested) && !cancelled;
  const message = cancelled ? 'Cancelled by user' : String(error?.message || error || 'Unexpected pipeline error');
  if (stage && ['queued', 'running'].includes(stage.status)) {
    updateStage(db, jobId, key, {
      status: paused ? 'paused' : 'failed',
      error: paused ? null : message,
      note: paused ? `${message} (paused)` : message,
      finished_at: new Date().toISOString(),
    });
  }
  updateJob(db, jobId, {
    status: paused ? 'paused' : (cancelled ? 'cancelled' : 'failed'),
    current_stage: key,
    error_message: paused ? null : (cancelled ? 'Cancelled by user.' : `${key} failed: ${message}`),
  });
  return true;
}
