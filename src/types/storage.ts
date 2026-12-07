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

export type ReconcileOptions = {
  adopt?: boolean;
  archiveOrphans?: boolean;
  repairMissing?: boolean;
  purgeArchive?: boolean;
  deleteSource?: boolean;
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
