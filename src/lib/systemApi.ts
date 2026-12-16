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

export function importFeedbackBatchRequest(payload: { job_id?: string; items: Array<Record<string, unknown>> }) {
  return postJson<{ ok: boolean; imported: number; updates: number }>('/api/feedback/import', payload);
}

export function seedHermesRequest() {
  return postJson<{ inserted?: number }>('/api/seed-hermes');
}

export function rollbackHermesWeightsRequest(snapshotId: string) {
  return postJson<{ ok: boolean; snapshotId: string; restored: number; label: string }>('/api/hermes/rollback', { snapshot_id: snapshotId });
}

export type BackupSnapshotInfo = {
  name: string;
  path: string;
  manifest: {
    version: number;
    createdAt: string;
    db?: { bytes: number } | null;
    jobs?: { files: number; bytes: number };
    uploads?: { files: number; bytes: number } | null;
  };
};

export function fetchBackups() {
  return api<{ backupsRoot: string; backups: BackupSnapshotInfo[] }>('/api/backup');
}

export function createBackupRequest(includeUploads = true) {
  return postJson<{ ok: boolean; destDir: string; manifest: BackupSnapshotInfo['manifest'] }>('/api/backup', { includeUploads });
}
