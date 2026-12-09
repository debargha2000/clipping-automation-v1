import { api, jsonRequest, postJson } from './http';
import type {
  Clip,
  DiscoveryMode,
  HermesReasoningLevel,
  JobBundle,
  ManualClipInput,
  RenderBatchScope,
} from '../types/domain';

export function fetchJobBundle(jobId: string) {
  return api<JobBundle>(`/api/jobs?id=${jobId}`);
}

export function createJobRequest(payload: Record<string, unknown>) {
  return postJson<{ id: string }>('/api/jobs', payload);
}

export function updateClipRequest(clipId: string, patch: Record<string, unknown>) {
  return jsonRequest<Clip & { learningUpdates?: number }>('/api/clips', 'PUT', { id: clipId, ...patch });
}

export function bulkTriageClipsRequest(
  jobId: string,
  action: 'approve_top_n' | 'reject_below',
  opts: { count?: number; min_score?: number } = {},
) {
  return postJson<{ ok: boolean; changed: number; status: string; learningUpdates: number }>(
    '/api/clips/bulk-triage',
    { job_id: jobId, action, ...opts },
  );
}

export function renderClipRequest(clipId: string) {
  return postJson(`/api/clips/${clipId}/render`);
}

export function updateTranscriptSegmentRequest(jobId: string, segmentId: string, text: string) {
  return jsonRequest<{ ok: boolean; segment: import('../types/domain').TranscriptSegment; invalidatedClipIds: string[] }>(
    `/api/jobs/${jobId}/transcript/${segmentId}`,
    'PUT',
    { text },
  );
}

export function createManualClipRequest(jobId: string, input: ManualClipInput) {
  return postJson<{ clip: Clip }>(`/api/jobs/${jobId}/clips`, input);
}

export function generateMoreClipsRequest(jobId: string, mode: DiscoveryMode, count: number) {
  return postJson<{ batch_index: number | null; clips: Clip[]; exhausted: boolean }>(
    `/api/jobs/${jobId}/more-clips`,
    { mode, count, render_top_n: 0 }
  );
}

export function renderClipsBatchRequest(jobId: string, scope: RenderBatchScope, count: number) {
  return postJson<{ ok: boolean; queued: number; clip_ids?: string[] }>(
    `/api/jobs/${jobId}/render-clips`,
    { scope, count }
  );
}

export function retryJobRequest(
  jobId: string,
  stage?: string,
  opts: { hermes_model?: string | null; hermes_reasoning?: HermesReasoningLevel } = {},
) {
  return postJson<{ ok: boolean; fromStage: string; hermes_model?: string | null; hermes_reasoning?: HermesReasoningLevel }>(
    `/api/jobs/${jobId}/retry`,
    { stage, ...opts },
  );
}

export function rescoreJobRequest(jobId: string) {
  return postJson(`/api/jobs/${jobId}/rescore`);
}

export function pauseJobRequest(jobId: string) {
  return postJson<{ ok: boolean; where: string; status: string }>(`/api/jobs/${jobId}/pause`);
}

export function resumeJobRequest(jobId: string, stage?: string) {
  return postJson<{ ok: boolean; fromStage: string; status: string }>(
    `/api/jobs/${jobId}/resume`,
    stage ? { stage } : {}
  );
}

export function cancelJobRequest(jobId: string) {
  return postJson(`/api/jobs/${jobId}/cancel`);
}

export function deleteJobRequest(jobId: string) {
  return jsonRequest('/api/jobs', 'DELETE', { id: jobId });
}
