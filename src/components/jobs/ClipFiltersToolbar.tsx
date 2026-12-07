import { Film, Loader2, Plus, RotateCcw, Sparkles } from 'lucide-react';
import type { RenderFilter } from '../../hooks/useJobDetail';
import type { Clip, Job } from '../../lib/api';

export function ClipFiltersToolbar({
  job,
  clips,
  hasTranscript,
  busyAction,
  moreCount,
  onMoreCountChange,
  batchFilter,
  onBatchFilterChange,
  renderFilter,
  onRenderFilterChange,
  stats,
  onGenerateMore,
  onRenderBatchScope,
}: {
  job: Job;
  clips: Clip[];
  hasTranscript: boolean;
  busyAction: string | null;
  moreCount: number;
  onMoreCountChange: (n: number) => void;
  batchFilter: number | 'all';
  onBatchFilterChange: (b: number | 'all') => void;
  renderFilter: RenderFilter;
  onRenderFilterChange: (f: RenderFilter) => void;
  stats: {
    rendered: number;
    failed: number;
    unrendered: number;
    unrenderedApproved: number;
    batchIndices: number[];
  };
  onGenerateMore: (mode: 'fixed' | 'all_best') => void;
  onRenderBatchScope: (scope: 'approved' | 'next_n' | 'all' | 'failed') => void;
}) {
  const canAct = hasTranscript && job.status !== 'processing' && job.status !== 'queued' && job.status !== 'paused';
  const sortedScores = clips.map(c => c.score).sort((a, b) => a - b);
  const minSc = sortedScores[0] ?? 0;
  const maxSc = sortedScores[sortedScores.length - 1] ?? 0;
  const medSc = sortedScores[Math.floor(sortedScores.length / 2)] ?? 0;
  const spread = maxSc - minSc;
  const dur = Math.max(1, Number(job.duration_sec || 0));
  const bucketTotal = dur > 1200 ? Math.min(12, Math.max(4, Math.round(dur / 1800))) : 4;
  const bucketHits = new Set(
    clips.map(c => Math.min(bucketTotal - 1, Math.max(0, Math.floor((((c.start_sec + c.end_sec) * 0.5) / dur) * bucketTotal))))
  ).size;

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4 mb-5">
        <div>
          <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)]">discovered &amp; rendered vertical shorts</div>
          <h2 className="serif text-3xl mt-1">
            Candidate Clips {clips.length > 0 ? <span className="text-[var(--color-ink-mute)] text-2xl">({clips.length})</span> : null}
          </h2>
          <p className="text-xs text-[var(--color-ink-dim)] mt-1 mono">
            Top reels render upfront; preview any remaining reel from the source VOD, edit hooks, render 9:16 on demand, or generate more batches.
          </p>
          {clips.length > 0 && (
            <div className="text-[11px] mono text-[var(--color-ink-mute)] mt-1.5 flex flex-wrap gap-3">
              <span>Score spread: {minSc}–{maxSc} (med {medSc}{spread <= 8 && clips.length >= 10 ? ' · compressed top band' : ''})</span>
              <span>Timeline coverage: {bucketHits}/{bucketTotal} slices</span>
            </div>
          )}
        </div>

        {canAct && (
          <div className="flex flex-wrap items-center gap-2">
            {stats.failed > 0 && (
              <button
                className="btn btn-primary text-xs"
                disabled={busyAction?.startsWith('render-batch:')}
                onClick={() => onRenderBatchScope('failed')}
              >
                {busyAction === 'render-batch:failed' ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}
                Retry failed ({stats.failed})
              </button>
            )}
            {stats.unrenderedApproved > 0 && (
              <button
                className="btn btn-primary text-xs"
                disabled={busyAction?.startsWith('render-batch:')}
                onClick={() => onRenderBatchScope('approved')}
              >
                {busyAction === 'render-batch:approved' ? <Loader2 size={13} className="animate-spin" /> : <Film size={13} />}
                Render approved ({stats.unrenderedApproved})
              </button>
            )}
            {stats.unrendered > 0 && (
              <button
                className="btn btn-ghost text-xs"
                disabled={busyAction?.startsWith('render-batch:')}
                onClick={() => onRenderBatchScope('next_n')}
              >
                {busyAction === 'render-batch:next_n' ? <Loader2 size={13} className="animate-spin" /> : <Film size={13} />}
                Render next {Math.min(job.render_top_n || 6, stats.unrendered)}
              </button>
            )}
            <div className="flex items-center rounded-lg border border-[var(--color-line)] bg-[#0d1016] p-0.5">
              <select
                aria-label="Next batch size"
                className="bg-transparent text-xs mono text-[var(--color-ink-dim)] px-2 py-1 focus:outline-none"
                value={moreCount}
                onChange={e => onMoreCountChange(parseInt(e.target.value, 10))}
              >
                <option value={5} className="bg-[#0d1016]">+5 reels</option>
                <option value={8} className="bg-[#0d1016]">+8 reels</option>
                <option value={12} className="bg-[#0d1016]">+12 reels</option>
                <option value={20} className="bg-[#0d1016]">+20 reels</option>
              </select>
              <button
                className="btn btn-primary text-xs py-1.5 px-2.5"
                disabled={busyAction?.startsWith('more:')}
                onClick={() => onGenerateMore('fixed')}
              >
                {busyAction === 'more:fixed' ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
                Generate next batch
              </button>
            </div>
            <button
              className="btn btn-ghost text-xs"
              disabled={busyAction?.startsWith('more:')}
              onClick={() => onGenerateMore('all_best')}
              title="Scan remaining unused transcript windows for any remaining strong reels"
            >
              {busyAction === 'more:all_best' ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
              Find remaining
            </button>
          </div>
        )}
      </div>

      {clips.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5 pb-3 border-b border-[var(--color-line)]">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onBatchFilterChange('all')}
              className={`chip border cursor-pointer transition-colors ${
                batchFilter === 'all'
                  ? 'bg-[#131d0f] border-[var(--color-accent)] text-[var(--color-accent)]'
                  : 'bg-[#0d1016] border-[var(--color-line)] text-[var(--color-ink-dim)]'
              }`}
            >
              All batches ({clips.length})
            </button>
            {stats.batchIndices.map(b => {
              const count = clips.filter(c => (c.batch_index || 1) === b).length;
              return (
                <button
                  key={b}
                  type="button"
                  onClick={() => onBatchFilterChange(b)}
                  className={`chip border cursor-pointer transition-colors ${
                    batchFilter === b
                      ? 'bg-[#131d0f] border-[var(--color-accent)] text-[var(--color-accent)]'
                      : 'bg-[#0d1016] border-[var(--color-line)] text-[var(--color-ink-dim)]'
                  }`}
                >
                  Batch {b} ({count})
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {([
              { key: 'all', label: `All (${clips.length})` },
              { key: 'rendered', label: `Rendered (${stats.rendered})` },
              { key: 'not_rendered', label: `On-demand (${stats.unrendered})` },
            ] as const).map(f => (
              <button
                key={f.key}
                type="button"
                onClick={() => onRenderFilterChange(f.key)}
                className={`chip border cursor-pointer transition-colors ${
                  renderFilter === f.key
                    ? 'bg-[#111924] border-[var(--color-accent-2)] text-[var(--color-accent-2)]'
                    : 'bg-[#0d1016] border-[var(--color-line)] text-[var(--color-ink-dim)]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
