import { api } from './api';

export type JobStorageAudit = {
  jobId: string;
  title: string;
  status: string;
  stage: string;
  durationSec: number;
  sourcePath: string | null;
  sourceExists: boolean;
  sourceInsideJobDir: boolean;
  dbCounts: {
    total: number;
    rendered: number;
    not_rendered: number;
    failed: number;
    rendering: number;
    approved: number;
    rejected: number;
    pending: number;
  };
  diskCounts: {
    mp4Count: number;
    assCount: number;
    srtCount: number;
    zeroByteFiles: number;
    archivedFiles: number;
  };
  drift: {
    adoptable: Array<{ clipId: string; file: string; bytes: number }>;
    missingRendered: Array<{ clipId: string; reason: string }>;
    orphanMp4s: Array<{ clipId: string | null; file: string; bytes: number }>;
    orphanSubs: Array<{ clipId: string | null; file: string; bytes: number }>;
  };
  storageBytes: {
    sourceBytes: number;
    renderedMp4Bytes: number;
    orphanMp4Bytes: number;
    subsBytes: number;
    orphanSubBytes: number;
    archiveBytes: number;
    otherJobBytes: number;
    totalJobDirBytes: number;
  };
};

export type StorageOverview = {
  jobs: JobStorageAudit[];
  totals: {
    sourceBytes: number;
    renderedMp4Bytes: number;
    orphanMp4Bytes: number;
    archiveBytes: number;
    totalJobDirBytes: number;
    adoptable: number;
    missingRendered: number;
    orphanFiles: number;
  };
  diskFreeBytes: number | null;
};

export type ReconcileResponse = {
  ok: boolean;
  adopted: Array<{ clipId: string }>;
  archived: Array<{ file: string }>;
  repaired: Array<{ clipId: string }>;
  skippedAdopt: Array<{ clipId: string; reason: string }>;
  purgedArchiveFiles: number;
  sourceDeleted: boolean;
  sourceDeleteSkipped: string | null;
  after: JobStorageAudit;
};

export function formatBytes(bytes: number | null | undefined): string {
  const b = Number(bytes || 0);
  if (b <= 0) return '0 B';
  if (b >= 1024 ** 3) return `${(b / (1024 ** 3)).toFixed(2)} GB`;
  if (b >= 1024 ** 2) return `${(b / (1024 ** 2)).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${b} B`;
}

export function fetchAllStorage() {
  return api<StorageOverview>('/api/storage');
}

export function fetchJobStorage(jobId: string) {
  return api<JobStorageAudit>(`/api/jobs/${jobId}/storage`);
}

export function reconcileJobStorageRequest(
  jobId: string,
  options: { adopt?: boolean; archiveOrphans?: boolean; repairMissing?: boolean; purgeArchive?: boolean; deleteSource?: boolean }
) {
  return api<ReconcileResponse>(`/api/jobs/${jobId}/reconcile`, {
    method: 'POST',
    body: JSON.stringify(options),
  });
}
