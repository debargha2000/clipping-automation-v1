import { Download, FlaskConical, Trophy, Upload } from 'lucide-react';
import type { BenchmarkRunRow, ScoringExperimentRow } from '../../lib/systemApi';

export function HermesAbLeaderboardPanel({
  experiments,
  runs,
  busy,
  onRunExperiment,
  onExportWeights,
  onImportWeightsJson,
}: {
  experiments: ScoringExperimentRow[];
  runs: BenchmarkRunRow[];
  busy: boolean;
  onRunExperiment: () => void;
  onExportWeights: () => void;
  onImportWeightsJson: (raw: string) => void;
}) {
  return (
    <section className="grid lg:grid-cols-2 gap-4">
      <div className="card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--color-ink-mute)] flex items-center gap-1.5">
            <FlaskConical size={12} className="text-[var(--color-accent)]" /> live a/b scoring &amp; federated weights
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className="btn btn-ghost text-xs py-1 px-2.5" disabled={busy} onClick={onRunExperiment}>
              Run A/B Test
            </button>
            <button type="button" className="btn btn-ghost text-xs py-1 px-2.5" onClick={onExportWeights}>
              <Download size={12} /> Export
            </button>
            <label className="btn btn-ghost text-xs py-1 px-2.5 cursor-pointer">
              <Upload size={12} /> Import
              <input
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={e => {
                  const f = e.target.files?.[0];
                  if (f) void f.text().then(onImportWeightsJson);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>
        {experiments.length === 0 ? (
          <div className="text-xs text-[var(--color-ink-mute)] mono">No A/B calibration comparisons yet.</div>
        ) : (
          <div className="divide-y divide-[var(--color-line)] border border-[var(--color-line)] rounded-lg text-xs">
            {experiments.slice(0, 5).map(exp => (
              <div key={exp.id} className="px-3 py-2 flex items-center justify-between gap-2">
                <div className="min-w-0 truncate">
                  <div className="font-medium truncate">{exp.name}</div>
                  <div className="mono text-[10px] text-[var(--color-ink-mute)]">
                    A ({exp.arm_a_label}): {exp.arm_a_score} · B ({exp.arm_b_label}): {exp.arm_b_score}
                  </div>
                </div>
                <span className="chip bg-[#141b25] border border-[var(--color-line)] text-[var(--color-accent)]">
                  win: {exp.winner}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card p-5 space-y-3">
        <div className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--color-ink-mute)] flex items-center gap-1.5">
          <Trophy size={12} className="text-[var(--color-accent-2)]" /> benchmark leaderboard ({runs.length})
        </div>
        {runs.length === 0 ? (
          <div className="text-xs text-[var(--color-ink-mute)] mono">No benchmark runs logged yet (post to /api/hermes/leaderboard).</div>
        ) : (
          <div className="divide-y divide-[var(--color-line)] border border-[var(--color-line)] rounded-lg text-xs">
            {runs.slice(0, 5).map(r => (
              <div key={r.id} className="px-3 py-2 flex items-center justify-between gap-2">
                <div className="min-w-0 truncate">
                  <div className="font-medium truncate">{r.label}</div>
                  <div className="mono text-[10px] text-[var(--color-ink-mute)]">{r.suite}</div>
                </div>
                <div className="mono text-[11px] text-[var(--color-ink-dim)] shrink-0">
                  {r.f1 != null ? `F1 ${r.f1.toFixed(2)}` : ''}{r.wer != null ? ` · WER ${(r.wer * 100).toFixed(1)}%` : ''}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
