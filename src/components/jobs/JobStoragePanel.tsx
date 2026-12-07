import { useCallback, useEffect, useState } from 'react';
import { Archive, CheckCircle2, HardDrive, Loader2, RefreshCw, Trash2, Wrench } from 'lucide-react';
import {
  fetchJobStorage,
  formatBytes,
  reconcileJobStorageRequest,
  type JobStorageAudit,
} from '../../lib/storageApi';

export function JobStoragePanel({
  jobId,
  jobStatus,
  clipsCount,
  onAfterChange,
  onNotice,
  onError,
}: {
  jobId: string;
  jobStatus: string;
  clipsCount: number;
  onAfterChange: () => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [audit, setAudit] = useState<JobStorageAudit | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const locked = jobStatus === 'queued' || jobStatus === 'processing' || jobStatus === 'paused';

  const loadAudit = useCallback(async () => {
    try {
      const data = await fetchJobStorage(jobId);
      setAudit(data);
    } catch {
      // Non-fatal while loading job detail
    }
  }, [jobId]);

  useEffect(() => {
    const t = setTimeout(() => { void loadAudit(); }, 0);
    return () => clearTimeout(t);
  }, [loadAudit, clipsCount, jobStatus]);

  async function runAction(
    key: string,
    opts: { adopt?: boolean; archiveOrphans?: boolean; repairMissing?: boolean; purgeArchive?: boolean; deleteSource?: boolean }
  ) {
    setBusy(key);
    try {
      const res = await reconcileJobStorageRequest(jobId, opts);
      setAudit(res.after);
      onAfterChange();
      if (opts.deleteSource) {
        onNotice(res.sourceDeleted
          ? 'Deleted original source video while preserving transcript, signals, subtitles, and rendered clips.'
          : (res.sourceDeleteSkipped || 'Source deletion skipped.'));
      } else if (opts.purgeArchive) {
        onNotice(`Purged ${res.purgedArchiveFiles} archived file(s) permanently.`);
      } else {
        onNotice(`Reconciled storage: adopted ${res.adopted.length}, repaired ${res.repaired.length}, archived ${res.archived.length} orphan file(s).`);
      }
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  if (!audit) return null;

  const driftTotal = audit.drift.adoptable.length + audit.drift.missingRendered.length + audit.drift.orphanMp4s.length + audit.drift.orphanSubs.length;
  const { sourceBytes, renderedMp4Bytes, orphanMp4Bytes, subsBytes, orphanSubBytes, archiveBytes, otherJobBytes } = audit.storageBytes;

  return (
    <section className="card p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          <HardDrive size={16} className="text-[var(--color-accent-2)]" />
          <h2 className="serif text-2xl text-[var(--color-ink)]">Storage &amp; Reconciliation</h2>
          <span className={`chip border ${
            driftTotal === 0
              ? 'bg-[#111a0f] border-[#1e3515] text-[var(--color-accent)]'
              : 'bg-[#1d1706] border-[#3a2d0b] text-[var(--color-warn)]'
          }`}>
            {driftTotal === 0 ? <CheckCircle2 size={11} /> : <Wrench size={11} />}
            {driftTotal === 0 ? 'DB & disk synced' : `${driftTotal} drift item(s) detected`}
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-ghost text-xs py-1.5 px-2.5" disabled={Boolean(busy)} onClick={() => { void loadAudit(); }}>
            <RefreshCw size={12} /> Refresh audit
          </button>
          <button
            type="button"
            className={driftTotal > 0 ? 'btn btn-primary text-xs py-1.5 px-3' : 'btn btn-ghost text-xs py-1.5 px-2.5'}
            disabled={locked || Boolean(busy)}
            onClick={() => { void runAction('reconcile', { adopt: true, archiveOrphans: true, repairMissing: true }); }}
          >
            {busy === 'reconcile' ? <Loader2 size={12} className="animate-spin" /> : <Wrench size={12} />}
            Reconcile drift
          </button>
          {audit.diskCounts.archivedFiles > 0 && (
            <button
              type="button"
              className="btn btn-ghost text-xs py-1.5 px-2.5"
              disabled={locked || Boolean(busy)}
              onClick={() => {
                if (confirm(`Permanently delete ${audit.diskCounts.archivedFiles} archived file(s) (${formatBytes(archiveBytes)})?`)) {
                  void runAction('purge', { adopt: false, archiveOrphans: false, repairMissing: false, purgeArchive: true });
                }
              }}
            >
              {busy === 'purge' ? <Loader2 size={12} className="animate-spin" /> : <Archive size={12} />}
              Purge archive ({formatBytes(archiveBytes)})
            </button>
          )}
          {audit.sourceExists && jobStatus === 'done' && (
            <button
              type="button"
              className="btn btn-danger text-xs py-1.5 px-2.5"
              disabled={locked || Boolean(busy)}
              onClick={() => {
                if (confirm(`Delete source file (${formatBytes(sourceBytes)})? Transcript, signals, subtitles, and rendered MP4 clips stay intact.`)) {
                  void runAction('del-src', { adopt: false, archiveOrphans: false, repairMissing: false, deleteSource: true });
                }
              }}
            >
              {busy === 'del-src' ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
              Delete source ({formatBytes(sourceBytes)})
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs mono">
        <div className="bg-[#0d1016] border border-[var(--color-line)] rounded-lg p-3">
          <div className="text-[10px] uppercase text-[var(--color-ink-mute)]">source video</div>
          <div className="text-sm text-[var(--color-ink)] mt-1">{audit.sourceExists ? formatBytes(sourceBytes) : 'deleted (kept transcript)'}</div>
        </div>
        <div className="bg-[#0d1016] border border-[var(--color-line)] rounded-lg p-3">
          <div className="text-[10px] uppercase text-[var(--color-ink-mute)]">rendered mp4s ({audit.dbCounts.rendered})</div>
          <div className="text-sm text-[var(--color-ink)] mt-1">{formatBytes(renderedMp4Bytes)}</div>
        </div>
        <div className="bg-[#0d1016] border border-[var(--color-line)] rounded-lg p-3">
          <div className="text-[10px] uppercase text-[var(--color-ink-mute)]">orphan drift</div>
          <div className={`text-sm mt-1 ${orphanMp4Bytes + orphanSubBytes > 0 ? 'text-[var(--color-warn)]' : 'text-[var(--color-ink)]'}`}>
            {formatBytes(orphanMp4Bytes + orphanSubBytes)} ({audit.drift.orphanMp4s.length} mp4 / {audit.drift.orphanSubs.length} sub)
          </div>
        </div>
        <div className="bg-[#0d1016] border border-[var(--color-line)] rounded-lg p-3">
          <div className="text-[10px] uppercase text-[var(--color-ink-mute)]">subs, signals &amp; audio</div>
          <div className="text-sm text-[var(--color-ink)] mt-1">{formatBytes(subsBytes + otherJobBytes)}</div>
        </div>
        <div className="bg-[#0d1016] border border-[var(--color-line)] rounded-lg p-3">
          <div className="text-[10px] uppercase text-[var(--color-ink-mute)]">archive (.archive/)</div>
          <div className="text-sm text-[var(--color-ink)] mt-1">{formatBytes(archiveBytes)} ({audit.diskCounts.archivedFiles} files)</div>
        </div>
      </div>
    </section>
  );
}
