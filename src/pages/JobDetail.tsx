import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { ClipCard } from '../components/jobs/ClipCard';
import { ClipFiltersToolbar } from '../components/jobs/ClipFiltersToolbar';
import { FeedbackModal, RejectModal } from '../components/jobs/ClipModals';
import { ExcitementTimeline } from '../components/jobs/ExcitementTimeline';
import { JobDetailHeader } from '../components/jobs/JobDetailHeader';
import { JobStoragePanel } from '../components/jobs/JobStoragePanel';
import { StageTimeline } from '../components/jobs/StageTimeline';
import { TranscriptAccordion } from '../components/jobs/TranscriptAccordion';
import { LoadingCard } from '../components/ui/Primitives';
import { ErrorBanner, NoticeBanner } from '../components/ui/StatusBanner';
import { useJobDetail } from '../hooks/useJobDetail';
import { isJobActive, isJobLocked, type Clip } from '../lib/api';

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

  if (loading) return <LoadingCard message="loading job…" />;
  if (!job) {
    return <div className="card p-8 text-[var(--color-danger)] mono text-sm">{err || 'Job not found.'}</div>;
  }

  const locked = isJobLocked(job.status);

  return (
    <div className="space-y-8">
      <JobDetailHeader
        job={job}
        hermesRun={hermesRuns[0]}
        hasTranscript={transcript.length > 0}
        clipsCount={clips.length}
        stats={stats}
        batchFilter={batchFilter}
        busyAction={busyAction}
        onPause={pauseJob}
        onResume={() => resumeJob()}
        onRetry={retryJob}
        onCancel={cancelJob}
        onRescore={rescoreClips}
        onRemove={removeJob}
      />

      {err && <ErrorBanner message={err} onDismiss={() => setErr(null)} />}
      {job.error_message && <ErrorBanner message={job.error_message} onRetry={() => retryJob()} />}
      {notice && <NoticeBanner message={notice} />}

      <StageTimeline
        stages={stages}
        renderedCount={stats.rendered}
        totalClips={clips.length}
        approved={stats.approved}
        rejected={stats.rejected}
        canRerun={!locked}
        onRetryStage={stageKey => retryJob(stageKey)}
        onResumeStage={stageKey => resumeJob(stageKey)}
      />

      <TranscriptAccordion transcript={transcript} />

      <JobStoragePanel
        jobId={job.id}
        jobStatus={job.status}
        clipsCount={clips.length}
        onAfterChange={() => { void load(); }}
        onNotice={setNotice}
        onError={setErr}
      />

      <ExcitementTimeline
        signals={signals}
        durationSec={job.duration_sec}
        busy={busyAction === 'manual-clip'}
        canCreate={!locked && Boolean(job.duration_sec)}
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
            {isJobActive(job.status)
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
