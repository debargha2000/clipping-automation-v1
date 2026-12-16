import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Download,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  isJobActive,
  isJobLocked,
  jobDiscoverySummary,
  jobRenderPolicySummary,
  jobStatusChipClass,
  type ClipStatsSummary,
  type HealthInfo,
  type HermesCliInfo,
  type HermesReasoningLevel,
  type HermesRun,
  type Job,
} from '../../lib/api';
import { StatusChip } from '../ui/Primitives';
import { formatModelOptionLabel, pickClosestReasoning, resolveModelEfforts } from './new/jobFormOptions';

export function JobDetailHeader({
  job,
  hermesRun,
  hermesCli,
  hasTranscript,
  clipsCount,
  stats,
  batchFilter,
  busyAction,
  onPause,
  onResume,
  onRetry,
  onCancel,
  onRescore,
  onRemove,
}: {
  job: Job;
  hermesRun?: HermesRun;
  hermesCli?: HermesCliInfo | null;
  hasTranscript: boolean;
  clipsCount: number;
  stats: ClipStatsSummary;
  batchFilter: number | 'all';
  busyAction: string | null;
  onPause: () => void;
  onResume: () => void;
  onRetry: (stage?: string, opts?: { hermes_model?: string | null; hermes_reasoning?: HermesReasoningLevel }) => void;
  onCancel: () => void;
  onRescore: () => void;
  onRemove: () => void;
}) {
  const locked = isJobLocked(job.status);
  const [modelDraft, setModelDraft] = useState<{ jobId: string; val: string } | null>(null);
  const [reasoningDraft, setReasoningDraft] = useState<{ jobId: string; val: HermesReasoningLevel } | null>(null);
  const retryModel = modelDraft?.jobId === job.id ? modelDraft.val : (job.hermes_model || '');
  const retryReasoning: HermesReasoningLevel = reasoningDraft?.jobId === job.id
    ? reasoningDraft.val
    : (job.hermes_reasoning || 'medium');
  const healthShim = hermesCli ? ({ hermes: hermesCli } as unknown as HealthInfo) : null;
  const { efforts } = resolveModelEfforts(healthShim, retryModel);
  const availableModels = hermesCli?.models || [];
  const metaChips = [
    `preset · ${job.preset}`,
    `reframe · ${job.reframe_mode}`,
    jobDiscoverySummary(job),
    jobRenderPolicySummary(job),
    `captions · ${job.subtitle_style || 'karaoke'}`,
    `model · ${job.hermes_model || hermesCli?.model || 'CLI default'}`,
    `reasoning · ${job.hermes_reasoning || 'medium'}`,
    ...(job.duration_sec ? [`${job.duration_sec.toFixed(1)}s source`] : []),
  ];

  return (
    <div className="space-y-4">
      <Link to="/" className="text-xs mono text-[var(--color-ink-mute)] hover:text-[var(--color-ink)] inline-flex items-center gap-1">
        <ArrowLeft size={12} /> all jobs
      </Link>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="serif text-3xl sm:text-4xl text-[var(--color-ink)] break-words min-w-0">{job.title}</h1>
          <span className={`${jobStatusChipClass(job.status)} shrink-0`}>{job.status} · {job.current_stage}</span>
        </div>
        <div className="mono text-xs text-[var(--color-ink-mute)] truncate max-w-full" title={job.stream_url}>{job.stream_url}</div>
        <div className="flex flex-wrap gap-2 items-center">
          {metaChips.map(label => (
            <StatusChip key={label} tone="neutral">{label}</StatusChip>
          ))}
          {hermesRun && (
            <StatusChip tone={hermesRun.mode === 'hermes_cli' ? 'accent' : 'warn'} className="max-w-full sm:max-w-[420px]" title={hermesRun.error || undefined}>
              <Sparkles size={10} className="shrink-0" />{' '}
              <span className="truncate">
                {hermesRun.mode === 'hermes_cli'
                  ? `Hermes CLI (${hermesRun.model || 'default'})`
                  : `Heuristic fallback${hermesRun.error ? ` · ${hermesRun.error}` : ''}`}
              </span>
            </StatusChip>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {isJobActive(job.status) && (
          <button className="btn btn-ghost" disabled={busyAction === 'pause'} onClick={onPause}>
            {busyAction === 'pause' ? <Loader2 size={14} className="animate-spin" /> : <Pause size={14} />}
            Pause
          </button>
        )}
        {job.status === 'paused' && (
          <button className="btn btn-primary" disabled={busyAction === 'resume'} onClick={onResume}>
            {busyAction === 'resume' ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
            Resume job
          </button>
        )}
        {(job.status === 'failed' || job.status === 'cancelled') && (
          <button className="btn btn-primary" disabled={busyAction === 'retry'} onClick={() => onRetry()}>
            {busyAction === 'retry' ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
            Retry {job.status === 'cancelled' ? 'job' : 'failed stage'}
          </button>
        )}
        {locked && (
          <button className="btn btn-danger" disabled={busyAction === 'cancel'} onClick={onCancel}>
            {busyAction === 'cancel' ? <Loader2 size={14} className="animate-spin" /> : <AlertTriangle size={14} />}
            Cancel job
          </button>
        )}
        {!locked && hasTranscript && (
          <div className="flex flex-wrap items-center gap-2 max-w-full">
            {availableModels.length > 0 && (
              <select
                className="inp text-xs py-2 px-2.5 w-full sm:w-auto sm:max-w-[230px]"
                aria-label="Hermes model for retry"
                value={retryModel}
                onChange={e => {
                  const nextModel = e.target.value;
                  const nextEfforts = resolveModelEfforts(healthShim, nextModel).efforts;
                  setModelDraft({ jobId: job.id, val: nextModel });
                  setReasoningDraft({ jobId: job.id, val: pickClosestReasoning(nextEfforts, retryReasoning) });
                }}
              >
                <option value="">
                  {hermesCli?.model ? `CLI default (${hermesCli.model})` : 'CLI default model'}
                </option>
                {availableModels.map(m => (
                  <option key={m.id} value={m.id}>{formatModelOptionLabel(m)}</option>
                ))}
              </select>
            )}
            <select
              className="inp text-xs py-2 px-2.5 w-[104px]"
              aria-label="Hermes reasoning for retry"
              value={retryReasoning}
              onChange={e => setReasoningDraft({ jobId: job.id, val: e.target.value as HermesReasoningLevel })}
            >
              {efforts.map(r => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
            <button
              className={hermesRun?.mode === 'heuristic_fallback' ? 'btn btn-primary' : 'btn btn-ghost'}
              disabled={busyAction === 'retry'}
              onClick={() => onRetry('score', { hermes_model: retryModel || null, hermes_reasoning: retryReasoning })}
            >
              {busyAction === 'retry' ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
              {hermesRun?.mode === 'heuristic_fallback' ? 'Retry Hermes AI selection' : 'Re-run Hermes AI'}
            </button>
          </div>
        )}
        {clipsCount > 0 && (
          <button className="btn btn-ghost" disabled={busyAction === 'rescore'} onClick={onRescore}>
            <RefreshCw size={14} className={busyAction === 'rescore' ? 'animate-spin' : ''} /> Apply feedback weights
          </button>
        )}
        {stats.rendered > 0 && (
          <a
            className="btn btn-primary"
            href={`/api/jobs/${job.id}/batch?scope=all${batchFilter !== 'all' ? `&batch=${batchFilter}` : ''}`}
          >
            <Download size={14} /> Download batch (.zip)
          </a>
        )}
        {stats.approved > 0 && stats.rendered > 0 && (
          <a
            className="btn btn-ghost"
            href={`/api/jobs/${job.id}/batch?scope=approved${batchFilter !== 'all' ? `&batch=${batchFilter}` : ''}`}
          >
            <Download size={14} /> Approved only ({stats.approved})
          </a>
        )}
        <a href={`/api/jobs/${job.id}/diagnostics`} className="btn btn-ghost text-xs" title="Download redacted diagnostics JSON">
          <Download size={14} /> Diagnostics
        </a>
        <button className="btn btn-danger sm:ml-auto" onClick={onRemove} title="Delete job">
          <Trash2 size={14} />
        </button>
      </div>
    </div>
  );
}
