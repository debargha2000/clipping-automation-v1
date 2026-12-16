import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Film, Sparkles } from 'lucide-react';
import { JobListRow } from '../components/jobs/JobListRow';
import { LoadingCard, StatCard } from '../components/ui/Primitives';
import { ErrorBanner } from '../components/ui/StatusBanner';
import { usePolling } from '../hooks/usePolling';
import {
  errMsg,
  fetchHealth,
  fetchHermesData,
  fetchJobs,
  formatWeightDeltaPct,
  isJobActive,
  pauseJobRequest,
  resumeJobRequest,
  type HealthInfo,
  type HermesData,
  type HermesRow,
  type Job,
} from '../lib/api';

export default function Dashboard() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [hermes, setHermes] = useState<HermesData | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [j, h, hl] = await Promise.allSettled([fetchJobs(), fetchHermesData(), fetchHealth()]);
    if (j.status === 'fulfilled') setJobs(j.value);
    if (h.status === 'fulfilled') setHermes(h.value);
    if (hl.status === 'fulfilled') setHealth(hl.value);
    const failed = [j, h, hl].find(r => r.status === 'rejected') as PromiseRejectedResult | undefined;
    if (j.status === 'rejected') setErr(errMsg(j.reason));
    else if (failed) setErr(`Some panels failed to load: ${errMsg(failed.reason)}`);
    else setErr(null);
  }, []);

  useEffect(() => {
    const id = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(id);
  }, [load]);

  usePolling(load, (jobs || []).some(j => isJobActive(j.status)), 1500);

  async function togglePauseResume(job: Job) {
    setBusyJobId(job.id);
    setErr(null);
    try {
      if (job.status === 'paused') await resumeJobRequest(job.id);
      else await pauseJobRequest(job.id);
      await load();
      setTimeout(() => { void load(); }, 350);
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setBusyJobId(null);
    }
  }

  return (
    <div className="space-y-8 sm:space-y-10">
      <section className="relative overflow-hidden card noise p-6 sm:p-8 md:p-10">
        <div className="grid-tex absolute inset-0 opacity-40 pointer-events-none" />
        <div className="relative grid lg:grid-cols-[1.35fr,1fr] gap-8 lg:gap-10 items-center">
          <div className="min-w-0">
            <div className="mono text-[10px] uppercase tracking-[0.25em] text-[var(--color-ink-mute)] mb-4">
              <span className="pulse-dot" />
              local worker active · sqlite persisted · {health?.hermes?.healthy ? `hermes cli (${health.hermes.model || 'ready'})` : 'hermes fallback ready'}
            </div>
            <h1 className="serif text-4xl sm:text-5xl md:text-6xl leading-[1.05] text-[var(--color-ink)]">
              Turn a <span className="italic text-[var(--color-accent)]">video or stream</span>
              <br />into vertical Shorts.
            </h1>
            <p className="mt-5 text-[var(--color-ink-dim)] max-w-xl leading-relaxed text-sm sm:text-base">
              Submit a local recording or authorized VOD URL. ClipSmith extracts audio with FFmpeg, transcribes via local <span className="text-[var(--color-ink)]">faster-whisper</span>, selects moments with <span className="text-[var(--color-ink)]">Hermes Agent</span>, burns captions, and renders playable 9:16 MP4s.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Link to="/new" className="btn btn-primary">Start a new job →</Link>
              <Link to="/setup" className="btn btn-ghost">System diagnostics</Link>
            </div>
          </div>

          <div className="relative min-w-0">
            <div className="card bg-[var(--color-panel-2)] p-5">
              <div className="flex items-center justify-between">
                <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)]">Hermes signal</div>
                <Sparkles size={14} className="text-[var(--color-accent)]" />
              </div>
              <div className="mt-4 grid grid-cols-3 gap-3 sm:gap-4">
                <StatCard variant="inline" label="heuristics" value={hermes?.memory?.length ?? '–'} />
                <StatCard variant="inline" label="feedback pts" value={hermes?.metrics?.totalFeedback ?? '–'} />
                <StatCard variant="inline" label="rendered mp4s" value={hermes?.metrics?.renderedClips ?? '–'} />
              </div>
              <div className="mt-5 border-t border-[var(--color-line)] pt-4 space-y-2 max-h-[180px] overflow-auto pr-2">
                {(hermes?.memory || []).slice(0, 5).map((m: HermesRow) => (
                  <div key={m.id} className="flex items-center justify-between gap-2 text-xs">
                    <span className="mono text-[var(--color-ink-dim)] truncate">{m.tag}</span>
                    <span className={`mono shrink-0 ${m.weight >= 1.0 ? 'text-[var(--color-accent)]' : 'text-[var(--color-danger)]'}`}>
                      {formatWeightDeltaPct(m.weight)}
                    </span>
                  </div>
                ))}
                {hermes?.memory?.length === 0 && (
                  <div className="text-xs text-[var(--color-ink-mute)]">No heuristics yet.</div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section>
        <div className="flex flex-wrap items-end justify-between gap-4 mb-5">
          <div className="min-w-0">
            <h2 className="serif text-3xl text-[var(--color-ink)]">Jobs</h2>
            <p className="text-sm text-[var(--color-ink-dim)] mono mt-1">Persisted in local SQLite (`data/clipsmith.db`). Refreshes keep full status and rendered files.</p>
          </div>
          <Link to="/new" className="btn btn-ghost shrink-0">+ New</Link>
        </div>

        {err && <ErrorBanner message={err} />}

        {jobs == null ? (
          <LoadingCard message="loading jobs…" />
        ) : jobs.length === 0 ? (
          <div className="card p-10 text-center">
            <Film className="mx-auto mb-3 text-[var(--color-ink-mute)]" size={28} />
            <div className="serif text-xl mb-1">No jobs yet</div>
            <div className="text-sm text-[var(--color-ink-dim)] mb-5">Upload a short test video or submit an authorized VOD link to render your first batch.</div>
            <Link to="/new" className="btn btn-primary">Start new job</Link>
          </div>
        ) : (
          <div className="card divide-y divide-[var(--color-line)] overflow-hidden">
            {jobs.map(j => (
              <JobListRow
                key={j.id}
                job={j}
                toggling={busyJobId === j.id}
                onTogglePauseResume={job => { void togglePauseResume(job); }}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
