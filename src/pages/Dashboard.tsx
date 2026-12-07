import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowUpRight, CheckCircle2, Clock, Film, Loader2, Pause, Play, Sparkles } from 'lucide-react';
import { usePolling } from '../hooks/usePolling';
import { api, errMsg, HealthInfo, HermesData, HermesRow, Job } from '../lib/api';
import { formatWeightDeltaPct, jobStatusChipClass } from '../lib/format';
import { pauseJobRequest, resumeJobRequest } from '../lib/jobsApi';

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <div className="serif text-2xl text-[var(--color-ink)]">{value}</div>
      <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mt-0.5">{label}</div>
    </div>
  );
}

export default function Dashboard() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [hermes, setHermes] = useState<HermesData | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [j, h, hl] = await Promise.allSettled([
      api<Job[]>('/api/jobs'),
      api<HermesData>('/api/hermes'),
      api<HealthInfo>('/api/health'),
    ]);
    if (j.status === 'fulfilled') setJobs(j.value);
    if (h.status === 'fulfilled') setHermes(h.value);
    if (hl.status === 'fulfilled') setHealth(hl.value);
    const failed = [j, h, hl].find(r => r.status === 'rejected') as PromiseRejectedResult | undefined;
    if (j.status === 'rejected') {
      setErr(errMsg(j.reason));
    } else if (failed) {
      setErr(`Some panels failed to load: ${errMsg(failed.reason)}`);
    } else {
      setErr(null);
    }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(id);
  }, [load]);

  const hasActive = (jobs || []).some(j => j.status === 'queued' || j.status === 'processing');
  usePolling(load, hasActive, 1500);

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
    <div className="space-y-10">
      <section className="relative overflow-hidden card noise p-8 md:p-10">
        <div className="grid-tex absolute inset-0 opacity-40 pointer-events-none" />
        <div className="relative grid md:grid-cols-[1.4fr,1fr] gap-10 items-center">
          <div>
            <div className="mono text-[10px] uppercase tracking-[0.25em] text-[var(--color-ink-mute)] mb-4">
              <span className="pulse-dot" />
              local worker active · sqlite persisted · {health?.hermes?.healthy ? `hermes cli (${health.hermes.model || 'ready'})` : 'hermes fallback ready'}
            </div>
            <h1 className="serif text-5xl md:text-6xl leading-[1.05] text-[var(--color-ink)]">
              Turn a <span className="italic text-[var(--color-accent)]">video or stream</span>
              <br />into vertical Shorts.
            </h1>
            <p className="mt-5 text-[var(--color-ink-dim)] max-w-xl leading-relaxed">
              Submit a local recording or authorized VOD URL. ClipSmith extracts audio with FFmpeg, transcribes via local <span className="text-[var(--color-ink)]">faster-whisper</span>, selects moments with <span className="text-[var(--color-ink)]">Hermes Agent</span>, burns captions, and renders playable 9:16 MP4s.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Link to="/new" className="btn btn-primary">Start a new job →</Link>
              <Link to="/setup" className="btn btn-ghost">System diagnostics</Link>
            </div>
          </div>

          <div className="relative">
            <div className="card bg-[var(--color-panel-2)] p-5">
              <div className="flex items-center justify-between">
                <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)]">Hermes signal</div>
                <Sparkles size={14} className="text-[var(--color-accent)]" />
              </div>
              <div className="mt-4 grid grid-cols-3 gap-4">
                <Metric label="heuristics" value={hermes?.memory?.length ?? '–'} />
                <Metric label="feedback pts" value={hermes?.metrics?.totalFeedback ?? '–'} />
                <Metric label="rendered mp4s" value={hermes?.metrics?.renderedClips ?? '–'} />
              </div>
              <div className="mt-5 border-t border-[var(--color-line)] pt-4 space-y-2 max-h-[180px] overflow-auto pr-2">
                {(hermes?.memory || []).slice(0, 5).map((m: HermesRow) => (
                  <div key={m.id} className="flex items-center justify-between text-xs">
                    <span className="mono text-[var(--color-ink-dim)]">{m.tag}</span>
                    <span className={`mono ${m.weight >= 1.0 ? 'text-[var(--color-accent)]' : 'text-[var(--color-danger)]'}`}>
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
        <div className="flex items-end justify-between mb-5">
          <div>
            <h2 className="serif text-3xl text-[var(--color-ink)]">Jobs</h2>
            <p className="text-sm text-[var(--color-ink-dim)] mono mt-1">Persisted in local SQLite (`data/clipsmith.db`). Refreshes keep full status and rendered files.</p>
          </div>
          <Link to="/new" className="btn btn-ghost">+ New</Link>
        </div>

        {err && <div className="card p-4 text-[var(--color-danger)] text-sm mono">{err}</div>}

        {jobs == null ? (
          <div className="card p-10 text-center text-[var(--color-ink-mute)] flex items-center justify-center gap-2">
            <Loader2 size={16} className="animate-spin" /> loading jobs…
          </div>
        ) : jobs.length === 0 ? (
          <div className="card p-10 text-center">
            <Film className="mx-auto mb-3 text-[var(--color-ink-mute)]" size={28} />
            <div className="serif text-xl mb-1">No jobs yet</div>
            <div className="text-sm text-[var(--color-ink-dim)] mb-5">Upload a short test video or submit an authorized VOD link to render your first batch.</div>
            <Link to="/new" className="btn btn-primary">Start new job</Link>
          </div>
        ) : (
          <div className="card divide-y divide-[var(--color-line)] overflow-hidden">
            {jobs.map(j => {
              const canPause = j.status === 'queued' || j.status === 'processing';
              const canResume = j.status === 'paused';
              const toggling = busyJobId === j.id;
              return (
                <div key={j.id} className="flex items-center gap-4 p-4 hover:bg-[#0e1017] transition-colors">
                  <Link to={`/jobs/${j.id}`} className="flex items-center gap-4 flex-1 min-w-0">
                    <div className="w-10 h-10 rounded-lg bg-[#141821] border border-[var(--color-line)] flex items-center justify-center shrink-0">
                      <Film size={16} className="text-[var(--color-ink-dim)]" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <div className="text-[var(--color-ink)] truncate">{j.title}</div>
                        <span className={jobStatusChipClass(j.status)}>
                          {j.status === 'processing' && <Loader2 size={10} className="animate-spin" />}
                          {j.status === 'queued' && <Clock size={10} />}
                          {j.status === 'paused' && <Pause size={10} />}
                          {j.status === 'failed' && <AlertTriangle size={10} />}
                          {j.status === 'done' && <CheckCircle2 size={10} />}
                          {j.status} · {j.current_stage}{(j.status === 'processing' || j.status === 'paused') ? ` (${j.progress_pct ?? 0}%)` : ''}
                        </span>
                      </div>
                      <div className="mono text-xs text-[var(--color-ink-mute)] truncate mt-0.5">{j.stream_url}</div>
                      {(j.status === 'processing' || j.status === 'paused') && (
                        <div className="mt-1.5 h-1 w-full rounded-full bg-[#141821] overflow-hidden">
                          <div
                            className={`h-full transition-all duration-300 ${j.status === 'paused' ? 'bg-[#60a5fa]' : 'bg-[var(--color-warn)]'}`}
                            style={{ width: `${j.progress_pct ?? 0}%` }}
                          />
                        </div>
                      )}
                    </div>
                    <div className="text-right hidden sm:block">
                      <div className="mono text-sm text-[var(--color-ink)]">
                        {j.discovery_mode === 'all_best' ? j.clips_generated : `${j.clips_generated}/${j.target_count}`}
                      </div>
                      <div className="mono text-[10px] text-[var(--color-ink-mute)] uppercase tracking-wider">
                        {j.discovery_mode === 'all_best' ? 'all best' : 'clips'}
                      </div>
                    </div>
                    <div className="text-right hidden md:block">
                      <div className="mono text-xs text-[var(--color-ink-dim)]">{new Date(j.created_at).toLocaleString()}</div>
                      <div className="mono text-[10px] text-[var(--color-ink-mute)] uppercase tracking-wider">{j.preset} · {j.reframe_mode}</div>
                    </div>
                  </Link>
                  <div className="flex items-center gap-2 shrink-0">
                    {(canPause || canResume) && (
                      <button
                        type="button"
                        disabled={toggling}
                        onClick={() => void togglePauseResume(j)}
                        title={canPause ? 'Pause job & save progress' : 'Resume paused job'}
                        aria-label={canPause ? `Pause ${j.title}` : `Resume ${j.title}`}
                        className={`btn text-xs py-1.5 px-2.5 ${canResume ? 'btn-primary' : 'btn-ghost'}`}
                      >
                        {toggling
                          ? <Loader2 size={13} className="animate-spin" />
                          : canPause
                            ? <><Pause size={13} /> Pause</>
                            : <><Play size={13} /> Play</>}
                      </button>
                    )}
                    <Link to={`/jobs/${j.id}`} className="p-1 text-[var(--color-ink-mute)] hover:text-[var(--color-ink)]" aria-label={`Open ${j.title}`}>
                      <ArrowUpRight size={16} />
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
