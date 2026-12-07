import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Loader2, Pause, Play, RotateCcw } from 'lucide-react';
import type { Stage } from '../../lib/api';

function formatElapsedMs(ms: number) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

const STAGE_STYLE_MAP = {
  queued: { icon: Clock, color: 'text-[var(--color-ink-mute)]', bg: 'bg-[#141821]', chip: 'queued' },
  running: { icon: Loader2, color: 'text-[var(--color-warn)]', bg: 'bg-[#1d1706]', chip: 'running' },
  paused: { icon: Pause, color: 'text-[#60a5fa]', bg: 'bg-[#0f1b29]', chip: 'paused' },
  done: { icon: CheckCircle2, color: 'text-[var(--color-accent)]', bg: 'bg-[#111a0f]', chip: 'done' },
  failed: { icon: AlertTriangle, color: 'text-[var(--color-danger)]', bg: 'bg-[#1b0f0f]', chip: 'failed' },
} as const;

function StageRow({
  s,
  nowMs,
  canRerun,
  onRetry,
  onResume,
}: {
  s: Stage;
  nowMs: number;
  canRerun: boolean;
  onRetry: () => void;
  onResume?: () => void;
}) {
  const info = STAGE_STYLE_MAP[s.status] || STAGE_STYLE_MAP.queued;
  const Icon = info.icon;
  const pct = s.status === 'done' ? 100 : Math.max(0, Math.min(100, Math.round(Number(s.progress ?? 0))));
  const startedMs = s.started_at ? Date.parse(s.started_at) : NaN;
  const finishedMs = s.finished_at ? Date.parse(s.finished_at) : NaN;
  const elapsedLabel = Number.isFinite(startedMs)
    ? formatElapsedMs((Number.isFinite(finishedMs) ? finishedMs : nowMs) - startedMs)
    : null;
  const barColor = s.status === 'failed'
    ? 'bg-[var(--color-danger)]'
    : s.status === 'running'
      ? 'bg-[var(--color-warn)]'
      : s.status === 'paused'
        ? 'bg-[#60a5fa]'
        : s.status === 'done'
          ? 'bg-[var(--color-accent)]'
          : 'bg-[#252b38]';

  return (
    <li className="pl-6 relative">
      <span className={`absolute -left-[9px] top-1 w-4 h-4 rounded-full border border-[var(--color-line)] ${info.bg} flex items-center justify-center`}>
        <Icon size={10} className={`${info.color} ${s.status === 'running' ? 'animate-spin' : ''}`} />
      </span>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm text-[var(--color-ink)]">{s.label}</span>
            {elapsedLabel && (
              <span className="mono text-[10px] text-[var(--color-ink-mute)]">· {elapsedLabel}</span>
            )}
          </div>
          <div className={`text-xs mono mt-0.5 break-words ${s.status === 'failed' ? 'text-[var(--color-danger)]' : 'text-[var(--color-ink-mute)]'}`}>
            {s.error || s.note}
          </div>
          <div className="mt-2 h-1.5 w-full rounded-full bg-[#141821] overflow-hidden">
            <div className={`h-full transition-all duration-300 ${barColor}`} style={{ width: `${pct}%` }} />
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {s.status === 'paused' && onResume && (
            <button type="button" onClick={onResume} className="btn btn-primary text-xs py-1 px-2">
              <Play size={12} /> Resume
            </button>
          )}
          {s.status === 'failed' && (
            <button type="button" onClick={onRetry} className="btn btn-ghost text-xs py-1 px-2">
              <RotateCcw size={12} /> Retry from here
            </button>
          )}
          {s.status === 'done' && canRerun && (
            <button type="button" onClick={onRetry} className="btn btn-ghost text-xs py-1 px-2 opacity-75 hover:opacity-100">
              <RotateCcw size={12} /> Re-run from here
            </button>
          )}
          <span className={`mono text-xs tabular-nums ${info.color}`}>{pct}%</span>
          <span className={`chip border ${info.bg} ${info.color} border-[var(--color-line)]`}>{info.chip}</span>
        </div>
      </div>
    </li>
  );
}

const STAGE_WEIGHTS: Record<string, number> = {
  ingest: 15,
  transcribe: 25,
  score: 25,
  cut: 5,
  edit: 5,
  render: 20,
  package: 5,
};

export function StageTimeline({
  stages,
  renderedCount,
  totalClips,
  approved,
  rejected,
  canRerun = true,
  onRetryStage,
  onResumeStage,
}: {
  stages: Stage[];
  renderedCount: number;
  totalClips: number;
  approved: number;
  rejected: number;
  canRerun?: boolean;
  onRetryStage: (stageKey: string) => void;
  onResumeStage?: (stageKey: string) => void;
}) {
  const hasRunning = stages.some(st => st.status === 'running');
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!hasRunning) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasRunning]);

  let weighted = 0;
  let totalW = 0;
  for (const st of stages) {
    const w = STAGE_WEIGHTS[st.key] ?? 10;
    const stPct = st.status === 'done' ? 100 : Math.max(0, Math.min(100, Number(st.progress ?? 0)));
    weighted += w * stPct;
    totalW += w;
  }
  const overallPct = totalW > 0 ? Math.round(weighted / totalW) : 0;

  return (
    <section className="card p-5">
      <div className="flex items-end justify-between mb-3 gap-4 flex-wrap">
        <div>
          <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)]">local execution pipeline</div>
          <div className="flex items-baseline gap-3 mt-1">
            <h2 className="serif text-2xl">7 stages</h2>
            <span className="mono text-xs text-[var(--color-accent)] tabular-nums">{overallPct}% overall</span>
          </div>
        </div>
        <div className="text-xs mono text-[var(--color-ink-mute)]">
          rendered: {renderedCount}/{totalClips} · approved: {approved} · rejected: {rejected}
        </div>
      </div>
      <div className="mb-5 h-1.5 w-full rounded-full bg-[#141821] overflow-hidden">
        <div className="h-full bg-[var(--color-accent)] transition-all duration-300" style={{ width: `${overallPct}%` }} />
      </div>

      <ol className="relative border-l border-[var(--color-line)] ml-2 space-y-4">
        {stages.map(s => (
          <StageRow
            key={s.id}
            s={s}
            nowMs={nowMs}
            canRerun={canRerun}
            onRetry={() => onRetryStage(s.key)}
            onResume={onResumeStage ? () => onResumeStage(s.key) : undefined}
          />
        ))}
      </ol>
    </section>
  );
}
