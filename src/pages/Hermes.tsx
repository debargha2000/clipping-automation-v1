import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, RotateCcw, Sparkles } from 'lucide-react';
import { CreatorProfilePanel } from '../components/hermes/CreatorProfilePanel';
import { HermesAbLeaderboardPanel } from '../components/hermes/HermesAbLeaderboardPanel';
import { HermesFeedbackLog, HermesMemoryTable, HermesRunsList } from '../components/hermes/HermesPanels';
import { LoadingCard, StatCard, StatusChip } from '../components/ui/Primitives';
import { ErrorBanner, NoticeBanner } from '../components/ui/StatusBanner';
import { usePolling } from '../hooks/usePolling';
import {
  errMsg, exportHermesWeightsRequest, fetchBenchmarkLeaderboard, fetchCreatorProfiles, fetchFeedback,
  fetchHermesData, fetchHermesExperiments, importHermesWeightsRequest,
  rollbackHermesWeightsRequest, runHermesExperimentRequest,
  type BenchmarkRunRow, type CreatorProfile, type Feedback, type HermesData, type ScoringExperimentRow,
} from '../lib/api';

export default function Hermes() {
  const [data, setData] = useState<HermesData | null>(null);
  const [feedback, setFeedback] = useState<Feedback[] | null>(null);
  const [experiments, setExperiments] = useState<ScoringExperimentRow[]>([]);
  const [runs, setRuns] = useState<BenchmarkRunRow[]>([]);
  const [profiles, setProfiles] = useState<CreatorProfile[]>([]);
  const [expBusy, setExpBusy] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async (forceRefresh = false) => {
    const [h, f, e, l, cp] = await Promise.allSettled([
      fetchHermesData(forceRefresh), fetchFeedback(), fetchHermesExperiments(), fetchBenchmarkLeaderboard(), fetchCreatorProfiles(),
    ]);
    if (h.status === 'fulfilled') setData(h.value);
    if (f.status === 'fulfilled') setFeedback(f.value);
    if (e.status === 'fulfilled') setExperiments(e.value.experiments);
    if (l.status === 'fulfilled') setRuns(l.value.runs);
    if (cp.status === 'fulfilled') setProfiles(cp.value.profiles || []);
    if (h.status === 'rejected') setErr(errMsg(h.reason));
    else if (f.status === 'rejected') setErr(`Feedback log failed to load: ${errMsg(f.reason)}`);
    else setErr(null);
  }, []);

  useEffect(() => {
    const id = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(id);
  }, [load]);

  const pollHermes = useCallback(() => load(false), [load]);
  usePolling(pollHermes, Boolean(data?.cli?.probing), 3000);

  async function handleRollback(snapshotId: string) {
    setRollingBackId(snapshotId);
    setNotice(null);
    setErr(null);
    try {
      const res = await rollbackHermesWeightsRequest(snapshotId);
      setNotice(`Restored ${res.restored} heuristic weight(s) from snapshot "${res.label}".`);
      await load();
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setRollingBackId(null);
    }
  }

  if (err && !data) return <ErrorBanner message={err} />;
  if (!data) return <LoadingCard message="loading Hermes…" />;

  const cliTone = data.cli?.probing ? 'cyan' : data.cli?.healthy ? 'accent' : 'warn';

  return (
    <div className="space-y-8 sm:space-y-10">
      <section className="card p-5 sm:p-8 noise relative overflow-hidden">
        <div className="grid-tex absolute inset-0 opacity-30" />
        <div className="relative flex items-start gap-6 flex-wrap">
          <div className="flex-1 min-w-0 sm:min-w-[280px]">
            <div className="mono text-[10px] uppercase tracking-[0.25em] text-[var(--color-ink-mute)]">
              <span className="pulse-dot" /> local hermes cli + persistent ranking memory
            </div>
            <h1 className="serif text-5xl mt-3">Hermes <span className="italic text-[var(--color-accent)]">Agent</span></h1>
            <p className="text-[var(--color-ink-dim)] mt-3 max-w-xl text-sm leading-relaxed">
              ClipSmith invokes your locally installed <span className="mono text-[var(--color-ink)]">hermes</span> CLI in single-turn tool mode (<span className="mono">--source tool --max-turns 1</span>) with the timestamped transcript, learned heuristic weights, and recent feedback notes. If the CLI is unreachable, it degrades cleanly to local transcript+audio scoring.
            </p>
            <div className="mt-5 flex flex-wrap gap-3 items-center">
              <button className="btn btn-ghost" onClick={() => { void load(true); }}><RefreshCw size={14} /> Refresh</button>
              <StatusChip tone={cliTone}>
                {data.cli?.probing ? <Loader2 size={12} className="animate-spin" /> : data.cli?.healthy ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
                {data.cli?.probing
                  ? 'Checking Hermes CLI status…'
                  : data.cli?.healthy
                    ? `${data.cli.version || 'Hermes CLI'} · ${data.cli.model || 'default'}`
                    : (data.cli?.statusText || 'Hermes CLI fallback mode')}
              </StatusChip>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 w-full sm:w-[320px] shrink-0">
            <StatCard label="heuristics" value={data.memory.length} />
            <StatCard label="feedback" value={data.metrics.totalFeedback} />
            <StatCard label="avg retention" value={data.metrics.avgRetention ? `${data.metrics.avgRetention}%` : '–'} />
            <StatCard label="avg views" value={data.metrics.avgViews ?? '–'} />
          </div>
        </div>
      </section>

      {notice && <NoticeBanner message={notice} />}
      {err && data && <ErrorBanner message={err} onDismiss={() => setErr(null)} />}
      <HermesRunsList runs={data.runs} />
      <HermesMemoryTable rows={data.memory} />
      {data.snapshots && data.snapshots.length > 0 && (
        <section className="card p-5 space-y-3">
          <div className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--color-ink-mute)]">
            weight versioning &amp; safety rollback ({data.snapshots.length})
          </div>
          <div className="divide-y divide-[var(--color-line)] border border-[var(--color-line)] rounded-lg overflow-hidden text-xs">
            {data.snapshots.slice(0, 8).map(snap => (
              <div key={snap.id} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-[#0d1016]">
                <div className="min-w-0">
                  <div className="text-[var(--color-ink)] truncate">{snap.label}</div>
                  <div className="mono text-[10px] text-[var(--color-ink-mute)]">
                    {snap.trigger} · {snap.feedback_count} feedback rows · {new Date(snap.created_at).toLocaleString()}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost text-xs py-1 px-2.5"
                  disabled={rollingBackId === snap.id}
                  onClick={() => { void handleRollback(snap.id); }}
                >
                  <RotateCcw size={12} /> {rollingBackId === snap.id ? 'Restoring…' : 'Rollback'}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
      <HermesFeedbackLog feedback={feedback || []} />
      <CreatorProfilePanel profiles={profiles} />
      <HermesAbLeaderboardPanel
        experiments={experiments}
        runs={runs}
        busy={expBusy}
        onRunExperiment={() => {
          setExpBusy(true);
          void runHermesExperimentRequest().then(() => { setNotice('Completed A/B calibration run.'); return load(); })
            .catch(e => setErr(errMsg(e))).finally(() => setExpBusy(false));
        }}
        onExportWeights={() => {
          void exportHermesWeightsRequest().then(json => {
            const blob = new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'clipsmith-weights.json';
            a.click();
          }).catch(e => setErr(errMsg(e)));
        }}
        onImportWeightsJson={raw => {
          try {
            const parsed = JSON.parse(raw);
            void importHermesWeightsRequest(parsed).then(r => { setNotice(`Imported ${r.updated} weights (snapshot saved).`); return load(); })
              .catch(e => setErr(errMsg(e)));
          } catch (e) { setErr(errMsg(e)); }
        }}
      />

      <section>
        <div className="card p-5 flex items-start gap-3">
          <Sparkles size={16} className="text-[var(--color-accent)] mt-1 shrink-0" />
          <div className="text-sm text-[var(--color-ink-dim)] leading-relaxed">
            <strong className="text-[var(--color-ink)]">What is learned vs. configured manually.</strong> ClipSmith automatically learns numeric weights for tags and hook length (<span className="mono">1/√n</span> online updates stored in <span className="mono">data/clipsmith.db</span>) and passes those weights plus recent review notes into Hermes CLI selection prompts. Model/provider choice (<span className="mono">hermes model</span>) and presets are configured manually; Hermes never autonomously modifies application code.
          </div>
        </div>
      </section>
    </div>
  );
}
