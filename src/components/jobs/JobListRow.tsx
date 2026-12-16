import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowUpRight, CheckCircle2, Clock, Film, Loader2, Pause, Play } from 'lucide-react';
import { formatDateTime, isJobActive, jobStatusChipClass, type Job } from '../../lib/api';
import { ProgressBar } from '../ui/Primitives';

export function JobListRow({
  job: j,
  toggling,
  onTogglePauseResume,
}: {
  job: Job;
  toggling: boolean;
  onTogglePauseResume: (job: Job) => void;
}) {
  const canPause = isJobActive(j.status);
  const canResume = j.status === 'paused';

  return (
    <div className="flex items-center gap-3 sm:gap-4 p-3.5 sm:p-4 hover:bg-[#0e1017] transition-colors">
      <Link to={`/jobs/${j.id}`} className="flex items-center gap-3 sm:gap-4 flex-1 min-w-0">
        <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-lg bg-[#141821] border border-[var(--color-line)] flex items-center justify-center shrink-0">
          <Film size={16} className="text-[var(--color-ink-dim)]" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <div className="text-[var(--color-ink)] truncate max-w-full">{j.title}</div>
            <span className={`${jobStatusChipClass(j.status)} shrink-0`}>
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
            <ProgressBar
              pct={j.progress_pct ?? 0}
              className="mt-1.5 h-1"
              colorClass={j.status === 'paused' ? 'bg-[#60a5fa]' : 'bg-[var(--color-warn)]'}
            />
          )}
        </div>
        <div className="text-right hidden sm:block shrink-0">
          <div className="mono text-sm text-[var(--color-ink)]">
            {j.discovery_mode === 'all_best' ? j.clips_generated : `${j.clips_generated}/${j.target_count}`}
          </div>
          <div className="mono text-[10px] text-[var(--color-ink-mute)] uppercase tracking-wider">
            {j.discovery_mode === 'all_best' ? 'all best' : 'clips'}
          </div>
        </div>
        <div className="text-right hidden md:block shrink-0">
          <div className="mono text-xs text-[var(--color-ink-dim)]">{formatDateTime(j.created_at)}</div>
          <div className="mono text-[10px] text-[var(--color-ink-mute)] uppercase tracking-wider">{j.preset} · {j.reframe_mode}</div>
        </div>
      </Link>
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {(canPause || canResume) && (
          <button
            type="button"
            disabled={toggling}
            onClick={() => onTogglePauseResume(j)}
            title={canPause ? 'Pause job & save progress' : 'Resume paused job'}
            aria-label={canPause ? `Pause ${j.title}` : `Resume ${j.title}`}
            className={`btn text-xs py-1.5 px-2.5 ${canResume ? 'btn-primary' : 'btn-ghost'}`}
          >
            {toggling ? <Loader2 size={13} className="animate-spin" /> : canPause ? <><Pause size={13} /> Pause</> : <><Play size={13} /> Play</>}
          </button>
        )}
        <Link to={`/jobs/${j.id}`} className="p-1 text-[var(--color-ink-mute)] hover:text-[var(--color-ink)]" aria-label={`Open ${j.title}`}>
          <ArrowUpRight size={16} />
        </Link>
      </div>
    </div>
  );
}
