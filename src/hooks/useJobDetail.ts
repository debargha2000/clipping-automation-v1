import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  areTrimBoundsDirty,
  cancelJobRequest,
  computeClipStats,
  createManualClipRequest,
  deleteJobRequest,
  errMsg,
  fetchJobBundle,
  generateMoreClipsRequest,
  isJobActive,
  pauseJobRequest,
  renderClipRequest,
  renderClipsBatchRequest,
  rescoreJobRequest,
  resumeJobRequest,
  retryJobRequest,
  updateClipRequest,
  type Clip,
  type DiscoveryMode,
  type HermesRun,
  type Job,
  type ManualClipInput,
  type RenderBatchScope,
  type RenderFilter,
  type SignalOverview,
  type Stage,
  type TranscriptSegment,
} from '../lib/api';
import { usePolling } from './usePolling';

export type { RenderFilter };

export function useJobDetail(id: string | undefined) {
  const nav = useNavigate();
  const [job, setJob] = useState<Job | null>(null);
  const [stages, setStages] = useState<Stage[]>([]);
  const [clips, setClips] = useState<Clip[]>([]);
  const [transcript, setTranscript] = useState<TranscriptSegment[]>([]);
  const [hermesRuns, setHermesRuns] = useState<HermesRun[]>([]);
  const [signals, setSignals] = useState<SignalOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [batchFilter, setBatchFilter] = useState<number | 'all'>('all');
  const [renderFilter, setRenderFilter] = useState<RenderFilter>('all');
  const [moreCount, setMoreCount] = useState<number>(8);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const data = await fetchJobBundle(id);
      setJob(data.job);
      setStages(data.stages);
      setClips(data.clips);
      setTranscript(data.transcript || []);
      setHermesRuns(data.hermesRuns || []);
      setSignals(data.signals ?? null);
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    const timer = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  const hasRenderingClip = useMemo(() => clips.some(c => c.render_status === 'rendering'), [clips]);
  const isRenderActionBusy = Boolean(busyAction && (busyAction.startsWith('rerender:') || busyAction.startsWith('render-batch:')));
  usePolling(load, isJobActive(job?.status) || hasRenderingClip || isRenderActionBusy, 900);

  const stats = useMemo(() => computeClipStats(clips, job?.duration_sec), [clips, job?.duration_sec]);

  const visibleClips = useMemo(() => clips.filter(c => {
    if (batchFilter !== 'all' && (c.batch_index || 1) !== batchFilter) return false;
    if (renderFilter === 'rendered' && c.render_status !== 'rendered') return false;
    if (renderFilter === 'not_rendered' && c.render_status === 'rendered') return false;
    return true;
  }), [clips, batchFilter, renderFilter]);

  async function runBusyAction(actionKey: string, task: () => Promise<void>, { reloadOnError = false } = {}) {
    setBusyAction(actionKey);
    setErr(null);
    setNotice(null);
    try {
      await task();
      await load();
    } catch (e: unknown) {
      setErr(errMsg(e));
      if (reloadOnError) await load();
    } finally {
      setBusyAction(null);
    }
  }

  async function updateClip(clip: Clip, patch: Partial<Clip>) {
    setNotice(null);
    setClips(cs => cs.map(c => (c.id === clip.id ? { ...c, ...patch } : c)));
    try {
      const res = await updateClipRequest(clip.id, patch);
      if (res.learningUpdates) {
        setNotice(`Saved decision and updated ${res.learningUpdates} Hermes memory weight(s).`);
      }
    } catch (e: unknown) {
      setErr(errMsg(e));
    }
    await load();
  }

  async function rerenderClip(clip: Clip, draft?: { hook: string; caption: string; start_sec?: number; end_sec?: number }) {
    if (!job) return;
    await runBusyAction(`rerender:${clip.id}`, async () => {
      const changedText = draft && (draft.hook !== clip.hook || draft.caption !== clip.caption);
      const changedBounds = draft && areTrimBoundsDirty(clip, draft.start_sec, draft.end_sec);
      if (changedText || changedBounds) {
        await updateClipRequest(clip.id, {
          hook: draft.hook,
          caption: draft.caption,
          ...(changedBounds ? { start_sec: draft.start_sec, end_sec: draft.end_sec } : {}),
        });
      }
      await renderClipRequest(clip.id);
      setNotice(clip.render_status === 'rendered' ? 'Re-rendering MP4 with updated trim & captions…' : 'Rendering 9:16 MP4 with synced captions…');
    }, { reloadOnError: true });
  }

  async function createManualClip(input: ManualClipInput) {
    if (!job) return;
    await runBusyAction('manual-clip', async () => {
      const res = await createManualClipRequest(job.id, input);
      setBatchFilter('all');
      setRenderFilter('all');
      setNotice(`Added manual clip (${res.clip.start_label}–${res.clip.end_label}) ready to preview or render.`);
    });
  }

  async function generateMoreClips(mode: DiscoveryMode) {
    if (!job) return;
    await runBusyAction(`more:${mode}`, async () => {
      const res = await generateMoreClipsRequest(job.id, mode, moreCount);
      if (res.exhausted || !res.clips.length) {
        setNotice('No additional distinct moments found beyond the existing batches.');
      } else {
        setBatchFilter(res.batch_index || 'all');
        setRenderFilter('all');
        setNotice(`Discovered ${res.clips.length} new reel(s) in Batch ${res.batch_index} ready to preview or render on demand.`);
      }
    });
  }

  async function renderClipsBatchScope(scope: RenderBatchScope) {
    if (!job) return;
    await runBusyAction(`render-batch:${scope}`, async () => {
      const res = await renderClipsBatchRequest(job.id, scope, job.render_top_n || 6);
      setNotice(res.queued > 0 ? `Queued ${res.queued} clip(s) for sequential 9:16 MP4 rendering…` : 'No unrendered clips matched that selection.');
    });
  }

  async function pauseJob() {
    if (!job) return;
    await runBusyAction('pause', async () => {
      await pauseJobRequest(job.id);
      setNotice('Pausing job & saving checkpoint (safe to shut down PC once paused)…');
      setTimeout(() => { void load(); }, 350);
    });
  }

  async function resumeJob(stage?: string) {
    if (!job) return;
    await runBusyAction('resume', async () => {
      const res = await resumeJobRequest(job.id, stage);
      setNotice(`Resuming job from stage "${res.fromStage}"…`);
    });
  }

  async function retryJob(stage?: string) {
    if (!job) return;
    await runBusyAction('retry', async () => {
      const res = await retryJobRequest(job.id, stage);
      setNotice(`Retrying pipeline from stage "${res.fromStage}"…`);
    });
  }

  async function rescoreClips() {
    if (!job) return;
    await runBusyAction('rescore', async () => {
      await rescoreJobRequest(job.id);
      setNotice('Re-scored and re-ranked clips using latest Hermes memory weights.');
    });
  }

  async function cancelJob() {
    if (!job) return;
    await runBusyAction('cancel', async () => {
      await cancelJobRequest(job.id);
      setNotice('Cancellation requested…');
    });
  }

  async function removeJob() {
    if (!job || !confirm('Delete this job, its transcript, and all rendered MP4 files?')) return;
    try {
      await deleteJobRequest(job.id);
      nav('/');
    } catch (e: unknown) {
      setErr(`Delete failed: ${errMsg(e)}`);
    }
  }

  return {
    job, stages, clips, visibleClips, transcript, hermesRuns, signals,
    loading, err, setErr, notice, setNotice, busyAction, batchFilter, setBatchFilter,
    renderFilter, setRenderFilter, moreCount, setMoreCount, stats, load,
    updateClip, rerenderClip, createManualClip, generateMoreClips,
    renderClipsBatchScope, pauseJob, resumeJob, retryJob, rescoreClips, cancelJob, removeJob,
  };
}
