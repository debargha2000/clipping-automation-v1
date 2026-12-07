import { api, postJson } from './http';
import type { JobStorageAudit, ReconcileOptions, ReconcileResponse, StorageOverview } from '../types/storage';

export function fetchAllStorage() {
  return api<StorageOverview>('/api/storage');
}

export function fetchJobStorage(jobId: string) {
  return api<JobStorageAudit>(`/api/jobs/${jobId}/storage`);
}

export function reconcileJobStorageRequest(jobId: string, options: ReconcileOptions) {
  return postJson<ReconcileResponse>(`/api/jobs/${jobId}/reconcile`, options);
}
