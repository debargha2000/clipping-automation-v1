import { api, postJson } from './http';
import type { Feedback, FeedbackSubmitInput, HealthInfo, HermesData, Job } from '../types/domain';

export function fetchHealth() {
  return api<HealthInfo>('/api/health');
}

export function fetchJobs() {
  return api<Job[]>('/api/jobs');
}

export function fetchHermesData(forceRefresh = false) {
  return api<HermesData>(forceRefresh ? '/api/hermes?refresh=1' : '/api/hermes');
}

export function fetchFeedback() {
  return api<Feedback[]>('/api/feedback');
}

export function submitFeedbackRequest(payload: FeedbackSubmitInput) {
  return postJson<{ ok: boolean; updates: number }>('/api/feedback', payload);
}

export function seedHermesRequest() {
  return postJson<{ inserted?: number }>('/api/seed-hermes');
}
