import { Terminal, TrendingDown, TrendingUp } from 'lucide-react';
import type { Feedback, HermesRow, HermesRun } from '../../lib/api';
import { formatWeightDeltaPct } from '../../lib/format';

export function HermesStatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="card bg-[var(--color-panel-2)] p-4">
      <div className="serif text-3xl text-[var(--color-ink)]">{value}</div>
      <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mt-1">{label}</div>
    </div>
  );
}

export function HermesRunsList({ runs }: { runs: HermesRun[] }) {
  return (
    <section>
      <h2 className="serif text-3xl mb-1">Hermes CLI invocation log</h2>
      <p className="text-xs text-[var(--color-ink-dim)] mono mb-5">Tracks real `hermes chat` executions vs. local heuristic fallback runs.</p>
      <div className="card overflow-hidden">
        {runs.length === 0 ? (
          <div className="p-6 text-sm text-[var(--color-ink-mute)]">No clip selection runs recorded yet.</div>
        ) : (
          runs.map(r => (
            <div key={r.id} className="px-5 py-3 border-b border-[var(--color-line)] last:border-0 flex flex-wrap items-center gap-3 text-xs">
              <span className={`chip border ${r.mode === 'hermes_cli' ? 'bg-[#111a0f] border-[#1e3515] text-[var(--color-accent)]' : 'bg-[#1d1706] border-[#3a2d0b] text-[var(--color-warn)]'}`}>
                <Terminal size={11} /> {r.mode}
              </span>
              <span className="mono text-[var(--color-ink)]">{r.model || 'local-scorer'}</span>
              <span className="mono text-[var(--color-ink-dim)] flex-1 truncate">{r.prompt_summary}</span>
              {r.duration_ms != null && <span className="mono text-[var(--color-ink-mute)]">{(r.duration_ms / 1000).toFixed(1)}s</span>}
              {r.error && <span className="mono text-[var(--color-danger)]">{r.error}</span>}
              <span className="mono text-[var(--color-ink-mute)]">{new Date(r.created_at).toLocaleString()}</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

export function HermesMemoryTable({ rows }: { rows: HermesRow[] }) {
  const sorted = [...rows].sort((a, b) => Math.abs(b.weight - 1) - Math.abs(a.weight - 1));
  const trainedCount = rows.filter(r => r.sample_size > 0).length;
  return (
    <section>
      <div className="flex flex-wrap items-center gap-3 mb-1">
        <h2 className="serif text-3xl">Learned heuristics</h2>
        <span className={`chip border ${
          trainedCount > 0
            ? 'bg-[#111a0f] border-[#1e3515] text-[var(--color-accent)]'
            : 'bg-[#1d1706] border-[#3a2d0b] text-[var(--color-warn)]'
        }`}>
          {trainedCount > 0
            ? `Trained on ${trainedCount}/${rows.length} tags`
            : 'Untrained seed weights (0 samples) — approve/reject clips or log metrics'}
        </span>
      </div>
      <p className="text-xs text-[var(--color-ink-dim)] mono mb-5">Weight &gt; 1.0 boosts matching clips; &lt; 1.0 penalizes them. Updated from Approve, Reject, and Metrics submissions.</p>

      <div className="card overflow-hidden">
        <div className="grid grid-cols-[1.4fr,1fr,0.6fr,0.6fr,0.6fr] gap-2 px-5 py-3 border-b border-[var(--color-line)] text-[10px] mono uppercase tracking-widest text-[var(--color-ink-mute)]">
          <div>heuristic</div>
          <div>lift</div>
          <div>weight</div>
          <div>confidence</div>
          <div>samples</div>
        </div>
        {sorted.map(m => (
          <div key={m.id} className="grid grid-cols-[1.4fr,1fr,0.6fr,0.6fr,0.6fr] gap-2 px-5 py-3 border-b border-[var(--color-line)] last:border-0 items-center">
            <div>
              <div className="text-sm text-[var(--color-ink)]">{m.tag}</div>
              <div className="text-[11px] text-[var(--color-ink-mute)] mt-0.5">{m.description}</div>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative flex-1 h-2 bg-[#141821] rounded-full overflow-hidden">
                <div className="absolute left-1/2 top-0 bottom-0 w-px bg-[var(--color-ink-mute)]/40" />
                <div
                  className="absolute top-0 bottom-0"
                  style={{
                    left: m.weight >= 1 ? '50%' : `${50 + ((m.weight - 1) / 1.2) * 50}%`,
                    width: `${Math.min(50, Math.abs(m.weight - 1) * 50)}%`,
                    background: m.weight >= 1 ? 'var(--color-accent)' : 'var(--color-danger)',
                  }}
                />
              </div>
              <span className={`mono text-xs w-[52px] text-right ${m.weight >= 1 ? 'text-[var(--color-accent)]' : 'text-[var(--color-danger)]'}`}>
                {formatWeightDeltaPct(m.weight)}
              </span>
              {m.weight >= 1 ? <TrendingUp size={12} className="text-[var(--color-accent)]" /> : <TrendingDown size={12} className="text-[var(--color-danger)]" />}
            </div>
            <div className="mono text-xs text-[var(--color-ink)]">{Number(m.weight).toFixed(2)}</div>
            <div>
              <div className="relative h-1.5 bg-[#141821] rounded-full overflow-hidden">
                <div className="absolute inset-y-0 left-0 bg-[var(--color-accent-2)]" style={{ width: `${Math.round(m.confidence * 100)}%` }} />
              </div>
              <div className="mono text-[10px] text-[var(--color-ink-mute)] mt-1">{Math.round(m.confidence * 100)}%</div>
            </div>
            <div className="mono text-xs text-[var(--color-ink-dim)]">{m.sample_size}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function HermesFeedbackLog({ feedback }: { feedback: Feedback[] }) {
  return (
    <section>
      <h2 className="serif text-3xl mb-1">Feedback log</h2>
      <p className="text-xs text-[var(--color-ink-dim)] mono mb-5">Every approval, rejection reason, and post-publish metric stored in SQLite (`feedback` table).</p>
      <div className="card overflow-hidden">
        {feedback.length === 0 && <div className="p-6 text-sm text-[var(--color-ink-mute)]">No feedback yet. Approve/reject a clip or submit metrics to train Hermes.</div>}
        {feedback.map(f => (
          <div key={f.id} className="grid grid-cols-6 gap-3 px-5 py-3 border-b border-[var(--color-line)] last:border-0 text-sm items-center">
            <div className="mono text-xs text-[var(--color-ink-mute)]">{new Date(f.created_at).toLocaleString()}</div>
            <div className="mono text-xs text-[var(--color-ink)]">{f.decision}</div>
            <div className="flex flex-wrap gap-1 col-span-2">
              {(f.tags_snapshot || []).map((t, i) => (
                <span key={i} className="chip bg-[#141821] text-[var(--color-ink-dim)] border border-[var(--color-line)]">#{t}</span>
              ))}
            </div>
            <div className="mono text-xs">{f.views != null ? `${f.views.toLocaleString()} views` : (f.notes || '–')}</div>
            <div className="mono text-xs">★ {f.viewer_rating ?? '–'}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
