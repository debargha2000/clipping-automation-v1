import { AlertTriangle, CheckCircle2, Clock, Loader2, RotateCcw } from 'lucide-react';
import type { Stage } from '../../lib/api';

const STAGE_STYLE_MAP = {
  queued: { icon: Clock, color: 'text-[var(--color-ink-mute)]', bg: 'bg-[#141821]', chip: 'queued' },
  running: { icon: Loader2, color: 'text-[var(--color-warn)]', bg: 'bg-[#1d1706]', chip: 'running' },
  done: { icon: CheckCircle2, color: 'text-[var(--color-accent)]', bg: 'bg-[#111a0f]', chip: 'done' },
  failed: { icon: AlertTriangle, color: 'text-[var(--color-danger)]', bg: 'bg-[#1b0f0f]', chip: 'failed' },
} as const;

function StageRow({ s, onRetry }: { s: Stage; onRetry: () => void }) {
  const info = STAGE_STYLE_MAP[s.status] || STAGE_STYLE_MAP.queued;
  const Icon = info.icon;
  return (
    <li className="pl-6 relative">
      <span className={`absolute -left-[9px] top-1 w-4 h-4 rounded-full border border-[var(--color-line)] ${info.bg} flex items-center justify-center`}>
        <Icon size={10} className={`${info.color} ${s.status === 'running' ? 'animate-spin' : ''}`} />
      </span>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm text-[var(--color-ink)]">{s.label}</div>
          <div className={`text-xs mono mt-0.5 break-words ${s.status === 'failed' ? 'text-[var(--color-danger)]' : 'text-[var(--color-ink-mute)]'}`}>
            {s.error || s.note}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {s.status === 'failed' && (
            <button type="button" onClick={onRetry} className="btn btn-ghost text-xs py-1 px-2">
              <RotateCcw size={12} /> Retry from here
            </button>
          )}
          <span className={`chip border ${info.bg} ${info.color} border-[var(--color-line)]`}>{info.chip}</span>
        </div>
      </div>
    </li>
  );
}

export function StageTimeline({
  stages,
  renderedCount,
  totalClips,
  approved,
  rejected,
  onRetryStage,
}: {
  stages: Stage[];
  renderedCount: number;
  totalClips: number;
  approved: number;
  rejected: number;
  onRetryStage: (stageKey: string) => void;
}) {
  return (
    <section className="card p-5">
      <div className="flex items-end justify-between mb-5">
        <div>
          <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)]">local execution pipeline</div>
          <h2 className="serif text-2xl mt-1">7 stages</h2>
        </div>
        <div className="text-xs mono text-[var(--color-ink-mute)]">
          rendered: {renderedCount}/{totalClips} · approved: {approved} · rejected: {rejected}
        </div>
      </div>

      <ol className="relative border-l border-[var(--color-line)] ml-2 space-y-4">
        {stages.map(s => (
          <StageRow key={s.id} s={s} onRetry={() => onRetryStage(s.key)} />
        ))}
      </ol>
    </section>
  );
}
