import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import {
  HermesFeedbackLog,
  HermesMemoryTable,
  HermesRunsList,
  HermesStatCard,
} from '../components/hermes/HermesPanels';
import { usePolling } from '../hooks/usePolling';
import { api, errMsg, Feedback, HermesData } from '../lib/api';

export default function Hermes() {
  const [data, setData] = useState<HermesData | null>(null);
  const [feedback, setFeedback] = useState<Feedback[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async (forceRefresh = false) => {
    const hermesUrl = forceRefresh ? '/api/hermes?refresh=1' : '/api/hermes';
    const [h, f] = await Promise.allSettled([api<HermesData>(hermesUrl), api<Feedback[]>('/api/feedback')]);
    if (h.status === 'fulfilled') setData(h.value);
    if (f.status === 'fulfilled') setFeedback(f.value);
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

  if (err && !data) return <div className="card p-6 text-[var(--color-danger)] mono text-sm">{err}</div>;
  if (!data) return <div className="card p-10 text-center text-[var(--color-ink-mute)]"><Loader2 className="inline animate-spin" size={16} /> loading Hermes…</div>;

  return (
    <div className="space-y-10">
      <section className="card p-8 noise relative overflow-hidden">
        <div className="grid-tex absolute inset-0 opacity-30" />
        <div className="relative flex items-start gap-6 flex-wrap">
          <div className="flex-1 min-w-[280px]">
            <div className="mono text-[10px] uppercase tracking-[0.25em] text-[var(--color-ink-mute)]">
              <span className="pulse-dot" /> local hermes cli + persistent ranking memory
            </div>
            <h1 className="serif text-5xl mt-3">Hermes <span className="italic text-[var(--color-accent)]">Agent</span></h1>
            <p className="text-[var(--color-ink-dim)] mt-3 max-w-xl text-sm leading-relaxed">
              ClipSmith invokes your locally installed <span className="mono text-[var(--color-ink)]">hermes</span> CLI in single-turn tool mode (<span className="mono">--source tool --max-turns 1</span>) with the timestamped transcript, learned heuristic weights, and recent feedback notes. If the CLI is unreachable, it degrades cleanly to local transcript+audio scoring.
            </p>
            <div className="mt-5 flex flex-wrap gap-3 items-center">
              <button className="btn btn-ghost" onClick={() => { void load(true); }}><RefreshCw size={14} /> Refresh</button>
              <span className={`chip border ${
                data.cli?.probing
                  ? 'bg-[#0f1a1c] border-[#153036] text-[var(--color-accent-2)]'
                  : data.cli?.healthy
                    ? 'bg-[#111a0f] border-[#1e3515] text-[var(--color-accent)]'
                    : 'bg-[#1d1706] border-[#3a2d0b] text-[var(--color-warn)]'
              }`}>
                {data.cli?.probing ? <Loader2 size={12} className="animate-spin" /> : data.cli?.healthy ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
                {data.cli?.probing
                  ? 'Checking Hermes CLI status…'
                  : data.cli?.healthy
                    ? `${data.cli.version || 'Hermes CLI'} · ${data.cli.model || 'default'}`
                    : (data.cli?.statusText || 'Hermes CLI fallback mode')}
              </span>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4 w-[320px]">
            <HermesStatCard label="heuristics" value={data.memory.length} />
            <HermesStatCard label="feedback" value={data.metrics.totalFeedback} />
            <HermesStatCard label="avg retention" value={data.metrics.avgRetention ? `${data.metrics.avgRetention}%` : '–'} />
            <HermesStatCard label="avg views" value={data.metrics.avgViews ?? '–'} />
          </div>
        </div>
      </section>

      <HermesRunsList runs={data.runs} />
      <HermesMemoryTable rows={data.memory} />
      <HermesFeedbackLog feedback={feedback || []} />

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
