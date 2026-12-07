import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Captions, CheckCircle2, Cpu, Database, HardDrive, Loader2, Sparkles } from 'lucide-react';
import { usePolling } from '../hooks/usePolling';
import { api, HealthInfo } from '../lib/api';
import { fetchAllStorage, formatBytes, type StorageOverview } from '../lib/storageApi';

export default function Setup() {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [storage, setStorage] = useState<StorageOverview | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadHealth = useCallback(() => {
    api<HealthInfo>('/api/health').then(setHealth).catch(() => {});
  }, []);

  useEffect(() => {
    api<HealthInfo>('/api/health').then(setHealth).catch(e => setErr(e.message));
    fetchAllStorage().then(setStorage).catch(() => {});
  }, []);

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
      ]
    : [];

  return (
    <div className="space-y-10">
      <section>
        <div className="mono text-[10px] uppercase tracking-[0.25em] text-[var(--color-ink-mute)]">local full-stack diagnostics</div>
        <h1 className="serif text-4xl mt-2">System & Pipeline Status</h1>
        <p className="text-[var(--color-ink-dim)] mt-3 max-w-2xl text-sm leading-relaxed">
          All video ingestion, transcription, vertical reframing, subtitle burning, Hermes CLI selection, and ZIP packaging run locally on your machine with zero paid transcription APIs required.
        </p>
      </section>

      {err && <div className="card p-4 text-[var(--color-danger)] mono text-sm">{err}</div>}
      {!health && !err && (
        <div className="card p-8 text-[var(--color-ink-mute)] flex items-center gap-2">
          <Loader2 size={16} className="animate-spin" /> Probing local binaries…
        </div>
      )}

      {health && (
        <section className="grid md:grid-cols-2 gap-4">
          {checks.map(c => {
            const probing = 'probing' in c && Boolean(c.probing);
            return (
              <div key={c.title} className="card p-5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <c.icon size={16} className={probing ? 'text-[var(--color-accent-2)]' : c.ok ? 'text-[var(--color-accent)]' : 'text-[var(--color-warn)]'} />
                    <div className="text-[var(--color-ink)]">{c.title}</div>
                  </div>
                  <span className={`chip border ${
                    probing
                      ? 'bg-[#0f1a1c] border-[#153036] text-[var(--color-accent-2)]'
                      : c.ok
                        ? 'bg-[#111a0f] border-[#1e3515] text-[var(--color-accent)]'
                        : 'bg-[#1d1706] border-[#3a2d0b] text-[var(--color-warn)]'
                  }`}>
                    {probing ? <Loader2 size={11} className="animate-spin" /> : c.ok ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
                    {probing ? 'checking' : c.ok ? 'ready' : 'unavailable'}
                  </span>
                </div>
                <div className="text-sm text-[var(--color-ink-dim)] mt-2 leading-relaxed">{c.detail}</div>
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
            <div className="bg-[#0d1016] border border-[var(--color-line)] rounded-lg p-3">
              <div className="text-[10px] uppercase text-[var(--color-ink-mute)]">sources total</div>
              <div className="text-base text-[var(--color-ink)] mt-1">{formatBytes(storage.totals.sourceBytes)}</div>
            </div>
            <div className="bg-[#0d1016] border border-[var(--color-line)] rounded-lg p-3">
              <div className="text-[10px] uppercase text-[var(--color-ink-mute)]">rendered mp4s</div>
              <div className="text-base text-[var(--color-ink)] mt-1">{formatBytes(storage.totals.renderedMp4Bytes)}</div>
            </div>
            <div className="bg-[#0d1016] border border-[var(--color-line)] rounded-lg p-3">
              <div className="text-[10px] uppercase text-[var(--color-ink-mute)]">orphan drift</div>
              <div className={`text-base mt-1 ${storage.totals.orphanFiles > 0 ? 'text-[var(--color-warn)]' : 'text-[var(--color-accent)]'}`}>
                {formatBytes(storage.totals.orphanMp4Bytes)} ({storage.totals.orphanFiles} files)
              </div>
            </div>
            <div className="bg-[#0d1016] border border-[var(--color-line)] rounded-lg p-3">
              <div className="text-[10px] uppercase text-[var(--color-ink-mute)]">archived backups</div>
              <div className="text-base text-[var(--color-ink)] mt-1">{formatBytes(storage.totals.archiveBytes)}</div>
            </div>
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

      <section className="card p-6 space-y-3 text-sm text-[var(--color-ink-dim)] leading-relaxed">
        <div className="serif text-2xl text-[var(--color-ink)]">Credentials, costs & limitations</div>
        <ul className="list-disc pl-5 space-y-1.5">
          <li><strong className="text-[var(--color-ink)]">Transcription cost:</strong> $0 — uses local <span className="mono">faster-whisper</span> (<span className="mono">base</span> model) inside <span className="mono">.venv</span>.</li>
          <li><strong className="text-[var(--color-ink)]">Hermes CLI:</strong> uses your existing <span className="mono">hermes</span> CLI auth & configured model/provider (<span className="mono">hermes status</span>). If offline or rate-limited, ClipSmith falls back to local transcript+audio scoring and logs the fallback explicitly.</li>
          <li><strong className="text-[var(--color-ink)]">Live streams:</strong> active live streams must finish before processing; ClipSmith checks <span className="mono">is_live</span> via <span className="mono">yt-dlp</span> and rejects active live URLs with an actionable error.</li>
          <li><strong className="text-[var(--color-ink)]">YouTube publishing:</strong> automated YouTube upload is intentionally not included (requires separate OAuth 2.0 channel credentials); download individual MP4s or batch ZIPs instead.</li>
        </ul>
      </section>
    </div>
  );
}
