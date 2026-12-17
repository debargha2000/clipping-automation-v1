import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ClipCard } from '../components/jobs/ClipCard';
import { ClipFiltersToolbar } from '../components/jobs/ClipFiltersToolbar';
import { ClipStudioModal } from '../components/jobs/ClipStudioModal';
import { ClipTriageBar } from '../components/jobs/ClipTriageBar';
import { FeedbackModal, RejectModal } from '../components/jobs/ClipModals';
import { ExcitementTimeline } from '../components/jobs/ExcitementTimeline';
import { JobDetailHeader } from '../components/jobs/JobDetailHeader';
import { JobStoragePanel } from '../components/jobs/JobStoragePanel';
import { PublishMatrixPanel } from '../components/jobs/PublishMatrixPanel';
import { StageTimeline } from '../components/jobs/StageTimeline';
import { TranscriptAccordion } from '../components/jobs/TranscriptAccordion';
import { LoadingCard } from '../components/ui/Primitives';
import { ErrorBanner, NoticeBanner } from '../components/ui/StatusBanner';
import { useJobDetail } from '../hooks/useJobDetail';
import { isJobActive, isJobLocked, type Clip } from '../lib/api';

export default function JobDetail() {
  const { id } = useParams();
  const {
    job, stages, clips, visibleClips, transcript, hermesRuns, hermesCli, signals,
    loading, err, setErr, notice, setNotice, busyAction, batchFilter, setBatchFilter,
    renderFilter, setRenderFilter, speakerFilter, setSpeakerFilter, speakers,
    moreCount, setMoreCount, stats, untrained, load,
    updateClip, updateTranscriptSegment, rerenderClip, createManualClip, generateMoreClips,
    renderClipsBatchScope, pauseJob, resumeJob, retryJob, rescoreClips, cancelJob, removeJob,
    bulkTriage, importMetrics,
  } = useJobDetail(id);

  const [feedbackFor, setFeedbackFor] = useState<Clip | null>(null);
  const [rejectFor, setRejectFor] = useState<Clip | null>(null);
  const [studioFor, setStudioFor] = useState<Clip | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (feedbackFor || rejectFor || studioFor || visibleClips.length === 0) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const key = e.key.toLowerCase();
      if (key !== 'j' && key !== 'k' && key !== 'a' && key !== 'r') return;
      e.preventDefault();
      const idx = Math.max(0, visibleClips.findIndex(c => c.id === selectedClipId));
      const activeClip = visibleClips[idx] || visibleClips[0];
      if (key === 'j') setSelectedClipId(visibleClips[Math.min(visibleClips.length - 1, selectedClipId ? idx + 1 : 0)].id);
      else if (key === 'k') setSelectedClipId(visibleClips[Math.max(0, selectedClipId ? idx - 1 : 0)].id);
      else if (key === 'a' && activeClip) void updateClip(activeClip, { status: 'approved' });
      else if (key === 'r' && activeClip) setRejectFor(activeClip);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [feedbackFor, rejectFor, studioFor, selectedClipId, visibleClips, updateClip]);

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
        hermesCli={hermesCli}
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

      <TranscriptAccordion transcript={transcript} canEdit={!locked} onEditSegment={updateTranscriptSegment} />

      <JobStoragePanel
        jobId={job.id}
        jobStatus={job.status}
        clipsCount={clips.length}
        onAfterChange={() => { void load(); }}
        onNotice={setNotice}
        onError={setErr}
      />

      <PublishMatrixPanel
        jobId={job.id}
        clips={clips}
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

        {clips.length > 0 && (
          <ClipTriageBar
            pendingCount={clips.filter(c => c.status === 'pending').length}
            untrained={untrained}
            busyAction={busyAction}
            onBulkApproveTop={n => { void bulkTriage('approve_top_n', { count: n }); }}
            onBulkRejectBelow={floor => { void bulkTriage('reject_below', { min_score: floor }); }}
            onImportMetrics={items => { void importMetrics(items); }}
          />
        )}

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

        {clips.length > 0 && speakers.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 mb-4">
            <span className="text-[11px] uppercase tracking-wider text-zinc-500 mr-1">Speaker:</span>
            {(['all', ...speakers] as const).map(sp => (
              <button
                key={sp}
                type="button"
                onClick={() => setSpeakerFilter(sp)}
                className={`chip border cursor-pointer transition-colors ${speakerFilter === sp ? 'bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-accent)]' : 'border-[var(--color-line)] text-zinc-400'}`}
              >
                {sp === 'all' ? 'All speakers' : sp}
              </button>
            ))}
          </div>
        )}

        {clips.length > 0 && visibleClips.length === 0 && (
          <div className="card p-8 text-sm text-[var(--color-ink-mute)] mono">
            No clips match the current batch / render filter.
          </div>
        )}

        <div className={
          visibleClips.length <= 1
            ? 'grid grid-cols-1 max-w-[440px] gap-5'
            : visibleClips.length === 2
              ? 'grid grid-cols-1 md:grid-cols-2 max-w-[920px] gap-5'
              : 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5'
        }>
          {visibleClips.map(c => (
            <ClipCard
              key={c.id}
              jobId={job.id}
              clip={c}
              selected={c.id === selectedClipId}
              canAdjustCrop={Number(job.video_width) > Number(job.video_height || 0) && job.reframe_mode !== 'split_screen'}
              maxDurationSec={Number(job.duration_sec || 0)}
              rerendering={busyAction === `rerender:${c.id}`}
              onUpdate={patch => updateClip(c, patch)}
              onReject={() => setRejectFor(c)}
              onRerender={draft => rerenderClip(c, draft)}
              onFeedback={() => setFeedbackFor(c)}
              onStudio={() => setStudioFor(c)}
            />
          ))}
        </div>
      </section>

      {feedbackFor && (
        <FeedbackModal clip={feedbackFor} onClose={() => { setFeedbackFor(null); load(); }} />
      )}
      {studioFor && (
        <ClipStudioModal job={job} clip={studioFor} onClose={() => setStudioFor(null)} onSaved={() => { void load(); }} />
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
