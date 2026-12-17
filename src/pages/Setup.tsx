import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Captions, CheckCircle2, Cpu, Database, Download, HardDrive, Loader2, Share2, Sparkles } from 'lucide-react';
import { LoadingCard, StatCard, StatusChip } from '../components/ui/Primitives';
import { ErrorBanner } from '../components/ui/StatusBanner';
import { usePolling } from '../hooks/usePolling';
import { IntegrationsPanel } from '../components/system/IntegrationsPanel';
import { errMsg, fetchAllStorage, fetchBackups, fetchHealth, fetchSocialHealth, formatBytes, createBackupRequest, type BackupSnapshotInfo, type HealthInfo, type SocialHealth, type StorageOverview } from '../lib/api';

export default function Setup() {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [storage, setStorage] = useState<StorageOverview | null>(null);
  const [backups, setBackups] = useState<BackupSnapshotInfo[]>([]);
  const [socialHealth, setSocialHealth] = useState<SocialHealth | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadHealth = useCallback(() => {
    fetchHealth().then(setHealth).catch(() => {});
  }, []);

  const loadBackups = useCallback(() => {
    fetchBackups().then(r => setBackups(r.backups || [])).catch(() => {});
  }, []);

  useEffect(() => {
    fetchHealth().then(setHealth).catch(e => setErr(errMsg(e)));
    fetchAllStorage().then(setStorage).catch(() => {});
    fetchSocialHealth().then(setSocialHealth).catch(() => {});
    loadBackups();
  }, [loadBackups]);

  async function runSnapshotBackup() {
    setBackupBusy(true);
    setBackupNotice(null);
    try {
      const res = await createBackupRequest(true);
      setBackupNotice(`Snapshot saved to ${res.destDir}`);
      loadBackups();
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setBackupBusy(false);
    }
  }

  usePolling(loadHealth, Boolean(health?.hermes?.probing), 3000);

  const checks = health
    ? [
        { icon: Database, title: 'Local SQLite store (node:sqlite)', ok: health.ok, detail: 'Persists jobs, stages, transcripts, clips, feedback, and Hermes memory in data/clipsmith.db' },
        { icon: Cpu, title: 'FFmpeg + FFprobe', ok: health.binaries.ffmpeg && health.binaries.ffprobe, detail: 'Extracts 16kHz audio, reframes 9:16 video, burns ASS subtitles, encodes H.264 MP4' },
        { icon: Captions, title: 'Local faster-whisper (.venv)', ok: health.binaries.python, detail: `Runs scripts/transcribe.py with word-level timestamps (${health.whisper ? `${health.whisper.cuda ? 'CUDA GPU' : 'CPU int8'} · model=${health.whisper.model}` : 'probing runtime…'}). Zero API cost.` },
        { icon: HardDrive, title: 'yt-dlp VOD downloader', ok: health.binaries.ytdlp, detail: 'Validates and downloads permitted VOD URLs (blocks active live streams cleanly)' },
        { icon: Sparkles, title: 'Hermes Agent CLI', ok: Boolean(health.hermes?.healthy), probing: Boolean(health.hermes?.probing), detail: health.hermes?.probing ? 'Probing Hermes CLI status…' : (health.hermes?.healthy ? `${health.hermes.version || 'Installed'} · ${health.hermes.model || 'default'} (${health.hermes.provider || 'configured'})` : (health.hermes?.statusText || 'Fallback heuristic scorer active when CLI unavailable')) },
        ...(health.resources ? [{
          icon: Cpu,
          title: `Adaptive CPU + GPU + RAM (${health.resources.mode})`,
          ok: true,
          detail: `${health.resources.cpuCount} threads · ${(health.resources.freeRamMb / 1024).toFixed(1)}/${(health.resources.totalRamMb / 1024).toFixed(1)} GiB free RAM · ${health.resources.gpuName ? `${health.resources.gpuName} (${health.resources.vramFreeMb}/${health.resources.vramTotalMb} MiB VRAM)` : 'CPU encoder'} · pools: ${health.resources.renderWorkers}x render, ${health.resources.framingWorkers}x framing, ${health.resources.whisperWorkers}x whisper, ${health.resources.jobConcurrency}x jobs`,
        }] : []),
        ...(socialHealth ? [{
          icon: Share2,
          title: 'Multi-account Social Publisher',
          ok: socialHealth.enabled && (['youtube', 'instagram', 'facebook', 'tiktok', 'linkedin', 'threads', 'bluesky', 'x'] as const).some(k => Boolean(socialHealth.platforms[k])),
          detail: `Scheduler: ${socialHealth.enabled ? 'active' : 'off (set CLIPSMITH_SOCIAL_ENABLED=1)'} · S3/R2 staging: ${socialHealth.platforms.s3Configured ? 'configured' : 'unset'} · Privacy lock: ${socialHealth.privacyLock ? 'ON' : 'OFF'} · Ready OAuth: ${(['youtube', 'instagram', 'facebook', 'tiktok', 'linkedin', 'threads', 'bluesky', 'x'] as const).filter(k => Boolean(socialHealth.platforms[k])).join(', ') || 'none (configure .env)'}`,
        }] : []),
      ]
    : [];

  return (
    <div className="space-y-10">
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mono text-[10px] uppercase tracking-[0.25em] text-[var(--color-ink-mute)]">local full-stack diagnostics</div>
          <h1 className="serif text-4xl mt-2">System &amp; Pipeline Status</h1>
          <p className="text-[var(--color-ink-dim)] mt-3 max-w-2xl text-sm leading-relaxed">
            All video ingestion, transcription, vertical reframing, subtitle burning, Hermes CLI selection, and ZIP packaging run locally on your machine with zero paid transcription APIs required.
          </p>
        </div>
        <a href="/api/diagnostics" className="btn btn-ghost text-xs">
          <Download size={13} /> Diagnostic JSON
        </a>
      </section>

      {err && <ErrorBanner message={err} />}
      {!health && !err && <LoadingCard message="Probing local binaries…" />}

      {health && (
        <section className="grid md:grid-cols-2 gap-4">
          {checks.map((c, idx) => {
            const probing = 'probing' in c && Boolean(c.probing);
            const tone = probing ? 'cyan' : c.ok ? 'accent' : 'warn';
            const spanLast = checks.length % 2 === 1 && idx === checks.length - 1 ? 'md:col-span-2' : '';
            return (
              <div key={c.title} className={`card p-5 min-w-0 ${spanLast}`.trim()}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <c.icon size={16} className={`shrink-0 ${probing ? 'text-[var(--color-accent-2)]' : c.ok ? 'text-[var(--color-accent)]' : 'text-[var(--color-warn)]'}`} />
                    <div className="text-[var(--color-ink)] break-words">{c.title}</div>
                  </div>
                  <StatusChip tone={tone} className="shrink-0">
                    {probing ? <Loader2 size={11} className="animate-spin" /> : c.ok ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
                    {probing ? 'checking' : c.ok ? 'ready' : 'unavailable'}
                  </StatusChip>
                </div>
                <div className="text-sm text-[var(--color-ink-dim)] mt-2 leading-relaxed break-words">{c.detail}</div>
              </div>
            );
          })}
        </section>
      )}

      {storage && (
        <section className="card p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="serif text-2xl text-[var(--color-ink)]">Storage &amp; Disk Footprint</div>
              <div className="text-xs mono text-[var(--color-ink-dim)] mt-1">
                Per-job source, rendered clips, and reclaimable orphan drift across data/jobs.
              </div>
            </div>
            {storage.diskFreeBytes != null && (
              <span className="chip bg-[#0d1016] border border-[var(--color-line)] text-[var(--color-accent-2)]">
                Free disk: {formatBytes(storage.diskFreeBytes)}
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mono text-xs">
            <StatCard variant="compact" label="sources total" value={formatBytes(storage.totals.sourceBytes)} valueClassName="text-base text-[var(--color-ink)]" />
            <StatCard variant="compact" label="rendered mp4s" value={formatBytes(storage.totals.renderedMp4Bytes)} valueClassName="text-base text-[var(--color-ink)]" />
            <StatCard
              variant="compact"
              label="orphan drift"
              value={`${formatBytes(storage.totals.orphanMp4Bytes)} (${storage.totals.orphanFiles} files)`}
              valueClassName={`text-base ${storage.totals.orphanFiles > 0 ? 'text-[var(--color-warn)]' : 'text-[var(--color-accent)]'}`}
            />
            <StatCard variant="compact" label="archived backups" value={formatBytes(storage.totals.archiveBytes)} valueClassName="text-base text-[var(--color-ink)]" />
          </div>
          {storage.jobs.length > 0 && (
            <div className="divide-y divide-[var(--color-line)] border border-[var(--color-line)] rounded-lg overflow-hidden text-xs mono">
              {storage.jobs.map(j => {
                const drift = j.drift.adoptable.length + j.drift.missingRendered.length + j.drift.orphanMp4s.length + j.drift.orphanSubs.length;
                return (
                  <div key={j.jobId} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-[#0d1016]">
                    <Link to={`/jobs/${j.jobId}`} className="text-[var(--color-ink)] hover:text-[var(--color-accent)] truncate max-w-[260px]">
                      {j.title}
                    </Link>
                    <div className="flex flex-wrap gap-3 text-[var(--color-ink-dim)]">
                      <span>src {formatBytes(j.storageBytes.sourceBytes)}</span>
                      <span>clips {formatBytes(j.storageBytes.renderedMp4Bytes)}</span>
                      <span>archive {formatBytes(j.storageBytes.archiveBytes)}</span>
                      <span className={drift > 0 ? 'text-[var(--color-warn)]' : 'text-[var(--color-accent)]'}>drift: {drift}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      <section className="card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="serif text-2xl text-[var(--color-ink)]">Snapshots &amp; Backups</div>
            <div className="text-xs mono text-[var(--color-ink-dim)] mt-1">
              Creates a WAL-consistent SQLite snapshot + jobs/uploads copy in sibling <span className="mono">clipsmith-backups/</span>.
            </div>
          </div>
          <button type="button" className="btn btn-primary text-xs py-1.5 px-3" disabled={backupBusy} onClick={() => { void runSnapshotBackup(); }}>
            {backupBusy ? <Loader2 size={12} className="animate-spin" /> : <Database size={12} />}
            {backupBusy ? 'Snapshotting…' : 'Create backup snapshot'}
          </button>
        </div>
        {backupNotice && <div className="text-xs mono text-[var(--color-accent)]">{backupNotice}</div>}
        {backups.length > 0 && (
          <div className="divide-y divide-[var(--color-line)] border border-[var(--color-line)] rounded-lg overflow-hidden text-xs mono">
            {backups.slice(0, 6).map(b => (
              <div key={b.name} className="px-4 py-2 flex flex-wrap items-center justify-between gap-2 bg-[#0d1016]">
                <span className="text-[var(--color-ink)]">{b.name}</span>
                <span className="text-[var(--color-ink-dim)]">
                  DB {formatBytes(b.manifest.db?.bytes || 0)} · jobs {formatBytes(b.manifest.jobs?.bytes || 0)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card p-6 space-y-3 text-sm text-[var(--color-ink-dim)] leading-relaxed">
        <div className="serif text-2xl text-[var(--color-ink)]">Credentials, costs &amp; limitations</div>
        <ul className="list-disc pl-5 space-y-1.5">
          <li><strong className="text-[var(--color-ink)]">Transcription cost:</strong> $0 — uses local <span className="mono">faster-whisper</span> (<span className="mono">base</span> model) inside <span className="mono">.venv</span>.</li>
          <li><strong className="text-[var(--color-ink)]">Hermes CLI:</strong> uses your existing <span className="mono">hermes</span> CLI auth &amp; configured model/provider (<span className="mono">hermes status</span>). If offline or rate-limited, ClipSmith falls back to local transcript+audio scoring and logs the fallback explicitly.</li>
          <li><strong className="text-[var(--color-ink)]">Live streams:</strong> active live streams must finish before processing; ClipSmith checks <span className="mono">is_live</span> via <span className="mono">yt-dlp</span> and rejects active live URLs with an actionable error.</li>
          <li><strong className="text-[var(--color-ink)]">Social publishing &amp; OAuth:</strong> configure provider client IDs/secrets in <span className="mono">.env</span> and connect accounts on <Link to="/social" className="text-[var(--color-accent)] underline">/social</Link> (Instagram Reels also requires public HTTPS S3/R2 staging; <span className="mono">CLIPSMITH_SOCIAL_PRIVACY_LOCK=1</span> keeps uploads private until relaxed).</li>
          <li><strong className="text-[var(--color-ink)]">Enterprise &amp; Automation portals:</strong> configure RSS <Link to="/watched-channels" className="text-[var(--color-accent)] underline">/watched-channels</Link>, workspace RBAC &amp; API keys at <Link to="/team" className="text-[var(--color-accent)] underline">/team</Link>, and shared assets at <Link to="/library" className="text-[var(--color-accent)] underline">/library</Link>.</li>
        </ul>
      </section>

      <IntegrationsPanel />
    </div>
  );
}
