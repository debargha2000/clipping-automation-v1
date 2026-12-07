import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Download, Loader2, Pause, Play, RefreshCw, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { ClipCard } from '../components/jobs/ClipCard';
import { ClipFiltersToolbar } from '../components/jobs/ClipFiltersToolbar';
import { FeedbackModal, RejectModal } from '../components/jobs/ClipModals';
import { ExcitementTimeline } from '../components/jobs/ExcitementTimeline';
import { JobStoragePanel } from '../components/jobs/JobStoragePanel';
import { StageTimeline } from '../components/jobs/StageTimeline';
import { TranscriptAccordion } from '../components/jobs/TranscriptAccordion';
import { ErrorBanner, NoticeBanner } from '../components/ui/StatusBanner';
import { useJobDetail } from '../hooks/useJobDetail';
import type { Clip } from '../lib/api';
import { jobDiscoverySummary, jobRenderPolicySummary, jobStatusChipClass } from '../lib/format';

export default function JobDetail() {
  const { id } = useParams();
  const {
    job, stages, clips, visibleClips, transcript, hermesRuns, signals,
    loading, err, setErr, notice, setNotice, busyAction, batchFilter, setBatchFilter,
    renderFilter, setRenderFilter, moreCount, setMoreCount, stats, load,
    updateClip, rerenderClip, createManualClip, generateMoreClips,
    renderClipsBatchScope, pauseJob, resumeJob, retryJob, rescoreClips, cancelJob, removeJob,
  } = useJobDetail(id);

  const [feedbackFor, setFeedbackFor] = useState<Clip | null>(null);
  const [rejectFor, setRejectFor] = useState<Clip | null>(null);

  if (loading) {
    return (
      <div className="card p-10 text-center text-[var(--color-ink-mute)]">
        <Loader2 className="inline animate-spin" size={16} /> loading job…
      </div>
    );
  }
  if (!job) {
    return <div className="card p-8 text-[var(--color-danger)] mono text-sm">{err || 'Job not found.'}</div>;
  }

  return (
    <div className="space-y-8">
      <div>
        <Link to="/" className="text-xs mono text-[var(--color-ink-mute)] hover:text-[var(--color-ink)] inline-flex items-center gap-1">
          <ArrowLeft size={12} /> all jobs
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-6 mt-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="serif text-4xl text-[var(--color-ink)] truncate">{job.title}</h1>
              <span className={jobStatusChipClass(job.status)}>{job.status} · {job.current_stage}</span>
            </div>
            <div className="mono text-xs text-[var(--color-ink-mute)] mt-1 truncate">{job.stream_url}</div>
            <div className="mt-3 flex flex-wrap gap-2 items-center">
              <span className="chip bg-[#141821] border border-[var(--color-line)] text-[var(--color-ink-dim)]">preset · {job.preset}</span>
              <span className="chip bg-[#141821] border border-[var(--color-line)] text-[var(--color-ink-dim)]">reframe · {job.reframe_mode}</span>
              <span className="chip bg-[#141821] border border-[var(--color-line)] text-[var(--color-ink-dim)]">{jobDiscoverySummary(job)}</span>
              <span className="chip bg-[#141821] border border-[var(--color-line)] text-[var(--color-ink-dim)]">{jobRenderPolicySummary(job)}</span>
              <span className="chip bg-[#141821] border border-[var(--color-line)] text-[var(--color-ink-dim)]">
                captions · {job.subtitle_style || 'karaoke'}
              </span>
              <span className="chip bg-[#141821] border border-[var(--color-line)] text-[var(--color-ink-dim)]">
                reasoning · {job.hermes_reasoning || 'medium'}
              </span>
              {job.duration_sec && (
                <span className="chip bg-[#141821] border border-[var(--color-line)] text-[var(--color-ink-dim)]">
                  {job.duration_sec.toFixed(1)}s source
                </span>
              )}
              {hermesRuns[0] && (
                <span
                  title={hermesRuns[0].error || undefined}
                  className={`chip border ${
                    hermesRuns[0].mode === 'hermes_cli'
                      ? 'bg-[#111a0f] border-[#1e3515] text-[var(--color-accent)]'
                      : 'bg-[#1d1706] border-[#3a2d0b] text-[var(--color-warn)]'
                  }`}
                >
                  <Sparkles size={10} /> {hermesRuns[0].mode === 'hermes_cli'
                    ? `Hermes CLI (${hermesRuns[0].model || 'default'})`
                    : `Heuristic fallback${hermesRuns[0].error ? ` · ${hermesRuns[0].error}` : ''}`}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {(job.status === 'queued' || job.status === 'processing') && (
              <button className="btn btn-ghost" disabled={busyAction === 'pause'} onClick={pauseJob}>
                {busyAction === 'pause' ? <Loader2 size={14} className="animate-spin" /> : <Pause size={14} />}
                Pause
              </button>
            )}
            {job.status === 'paused' && (
              <button className="btn btn-primary" disabled={busyAction === 'resume'} onClick={() => resumeJob()}>
                {busyAction === 'resume' ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
                Resume job
              </button>
            )}
            {(job.status === 'failed' || job.status === 'cancelled') && (
              <button className="btn btn-primary" disabled={busyAction === 'retry'} onClick={() => retryJob()}>
                {busyAction === 'retry' ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
                Retry {job.status === 'cancelled' ? 'job' : 'failed stage'}
              </button>
            )}
            {(job.status === 'queued' || job.status === 'processing' || job.status === 'paused') && (
              <button className="btn btn-danger" disabled={busyAction === 'cancel'} onClick={cancelJob}>
                {busyAction === 'cancel' ? <Loader2 size={14} className="animate-spin" /> : <AlertTriangle size={14} />}
                Cancel job
              </button>
            )}
            {(job.status !== 'queued' && job.status !== 'processing' && job.status !== 'paused') && transcript.length > 0 && (
              <button
                className={hermesRuns[0]?.mode === 'heuristic_fallback' ? 'btn btn-primary' : 'btn btn-ghost'}
                disabled={busyAction === 'retry'}
                onClick={() => retryJob('score')}
              >
                {busyAction === 'retry' ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                {hermesRuns[0]?.mode === 'heuristic_fallback' ? 'Retry Hermes AI selection' : 'Re-run Hermes AI'}
              </button>
            )}
            {clips.length > 0 && (
              <button className="btn btn-ghost" disabled={busyAction === 'rescore'} onClick={rescoreClips}>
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
            <button className="btn btn-danger" onClick={removeJob} title="Delete job">
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      </div>

      {err && <ErrorBanner message={err} onDismiss={() => setErr(null)} />}
      {job.error_message && <ErrorBanner message={job.error_message} onRetry={() => retryJob()} />}
      {notice && <NoticeBanner message={notice} />}

      <StageTimeline
        stages={stages}
        renderedCount={stats.rendered}
        totalClips={clips.length}
        approved={stats.approved}
        rejected={stats.rejected}
        canRerun={job.status !== 'queued' && job.status !== 'processing' && job.status !== 'paused'}
        onRetryStage={stageKey => retryJob(stageKey)}
        onResumeStage={stageKey => resumeJob(stageKey)}
      />

      <TranscriptAccordion transcript={transcript} />

      <JobStoragePanel
        jobId={job.id}
        jobStatus={job.status}
        clipsCount={clips.length}
        onAfterChange={() => { void load(); }}
        onNotice={msg => setNotice(msg)}
        onError={msg => setErr(msg)}
      />

      <ExcitementTimeline
        signals={signals}
        durationSec={job.duration_sec}
        busy={busyAction === 'manual-clip'}
        canCreate={job.status !== 'processing' && job.status !== 'queued' && job.status !== 'paused' && Boolean(job.duration_sec)}
        onCreateClip={createManualClip}
      />

      <section>
        <ClipFiltersToolbar
          job={job}
          clips={clips}
          hasTranscript={transcript.length > 0}
          busyAction={busyAction}
          moreCount={moreCount}
          onMoreCountChange={setMoreCount}
          batchFilter={batchFilter}
          onBatchFilterChange={setBatchFilter}
          renderFilter={renderFilter}
          onRenderFilterChange={setRenderFilter}
          stats={stats}
          onGenerateMore={generateMoreClips}
          onRenderBatchScope={renderClipsBatchScope}
        />

        {clips.length === 0 && (
          <div className="card p-8 text-sm text-[var(--color-ink-mute)] mono">
            {job.status === 'processing' || job.status === 'queued'
              ? `Pipeline is running (${job.current_stage} · ${job.progress_pct ?? 0}% overall)…`
              : job.status === 'paused'
                ? `Job is paused at ${job.current_stage} (${job.progress_pct ?? 0}% overall) — progress and .part downloads are saved across restarts. Click Resume job to continue.`
                : job.discovery_mode === 'all_best'
                  ? `No peak moments exceeded score ≥ ${job.min_score ?? 55}. Use "+8 reels / Generate next batch" for fixed picks or lower the threshold.`
                  : 'No clips generated yet.'}
          </div>
        )}

        {clips.length > 0 && visibleClips.length === 0 && (
          <div className="card p-8 text-sm text-[var(--color-ink-mute)] mono">
            No clips match the current batch / render filter.
          </div>
        )}

        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-5">
          {visibleClips.map(c => (
            <ClipCard
              key={c.id}
              jobId={job.id}
              clip={c}
              maxDurationSec={Number(job.duration_sec || 0)}
              rerendering={busyAction === `rerender:${c.id}`}
              onUpdate={patch => updateClip(c, patch)}
              onReject={() => setRejectFor(c)}
              onRerender={draft => rerenderClip(c, draft)}
              onFeedback={() => setFeedbackFor(c)}
            />
          ))}
        </div>
      </section>

      {feedbackFor && (
        <FeedbackModal clip={feedbackFor} onClose={() => { setFeedbackFor(null); load(); }} />
      )}
      {rejectFor && (
        <RejectModal
          clip={rejectFor}
          onConfirm={async reason => {
            await updateClip(rejectFor, { status: 'rejected', rejection_reason: reason || null });
            setRejectFor(null);
          }}
          onClose={() => setRejectFor(null)}
        />
      )}
    </div>
  );
}
