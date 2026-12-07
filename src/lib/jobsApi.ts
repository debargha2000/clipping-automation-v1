import { api } from './http';
import type { Clip, JobBundle } from '../types/domain';

export function fetchJobBundle(jobId: string) {
  return api<JobBundle>(`/api/jobs?id=${jobId}`);
}

export function createJobRequest(payload: Record<string, unknown>) {
  return api<{ id: string }>('/api/jobs', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateClipRequest(clipId: string, patch: Record<string, unknown>) {
  return api<Clip & { learningUpdates?: number }>('/api/clips', {
    method: 'PUT',
    body: JSON.stringify({ id: clipId, ...patch }),
  });
}

export function renderClipRequest(clipId: string) {
  return api(`/api/clips/${clipId}/render`, { method: 'POST', body: JSON.stringify({}) });
}

export function createManualClipRequest(jobId: string, input: { start_sec?: number; end_sec?: number; peak_sec?: number }) {
  return api<{ clip: Clip }>(`/api/jobs/${jobId}/clips`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function generateMoreClipsRequest(jobId: string, mode: 'fixed' | 'all_best', count: number) {
  return api<{ batch_index: number | null; clips: Clip[]; exhausted: boolean }>(`/api/jobs/${jobId}/more-clips`, {
    method: 'POST',
    body: JSON.stringify({ mode, count, render_top_n: 0 }),
  });
}

export function renderClipsBatchRequest(jobId: string, scope: 'approved' | 'next_n' | 'all' | 'failed', count: number) {
  return api<{ ok: boolean; queued: number; clip_ids?: string[] }>(`/api/jobs/${jobId}/render-clips`, {
    method: 'POST',
    body: JSON.stringify({ scope, count }),
  });
}

export function retryJobRequest(jobId: string, stage?: string) {
  return api<{ ok: boolean; fromStage: string }>(`/api/jobs/${jobId}/retry`, {
    method: 'POST',
    body: JSON.stringify({ stage }),
  });
}

export function rescoreJobRequest(jobId: string) {
  return api(`/api/jobs/${jobId}/rescore`, { method: 'POST', body: JSON.stringify({}) });
}

export function pauseJobRequest(jobId: string) {
  return api<{ ok: boolean; where: string; status: string }>(`/api/jobs/${jobId}/pause`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function resumeJobRequest(jobId: string, stage?: string) {
  return api<{ ok: boolean; fromStage: string; status: string }>(`/api/jobs/${jobId}/resume`, {
    method: 'POST',
    body: JSON.stringify(stage ? { stage } : {}),
  });
}

export function cancelJobRequest(jobId: string) {
  return api(`/api/jobs/${jobId}/cancel`, { method: 'POST', body: JSON.stringify({}) });
}

export function deleteJobRequest(jobId: string) {
  return api('/api/jobs', { method: 'DELETE', body: JSON.stringify({ id: jobId }) });
}
