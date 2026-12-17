import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  cancelJobRequest,
  computeClipStats,
  deleteJobRequest,
  errMsg,
  fetchHermesData,
  fetchJobBundle,
  isJobActive,
  pauseJobRequest,
  rescoreJobRequest,
  resumeJobRequest,
  retryJobRequest,
  type Clip,
  type HermesCliInfo,
  type HermesReasoningLevel,
  type HermesRun,
  type Job,
  type RenderFilter,
  type SignalOverview,
  type Stage,
  type TranscriptSegment,
} from '../lib/api';
import { createJobClipActions } from './useClipActions';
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
  const [speakerFilter, setSpeakerFilter] = useState<string>('all');
  const [moreCount, setMoreCount] = useState<number>(8);
  const [untrained, setUntrained] = useState(false);
  const [hermesCli, setHermesCli] = useState<HermesCliInfo | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const [data, hermes] = await Promise.all([
        fetchJobBundle(id),
        fetchHermesData().catch(() => null),
      ]);
      setJob(data.job);
      setStages(data.stages);
      setClips(data.clips);
      setTranscript(data.transcript || []);
      setHermesRuns(data.hermesRuns || []);
      setSignals(data.signals ?? null);
      if (hermes) {
        setHermesCli(hermes.cli ?? null);
        setUntrained((hermes.metrics?.totalFeedback || 0) === 0);
      }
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

  const speakers = useMemo(() => {
    const uniq = new Set<string>();
    for (const s of transcript) {
      if (s.speaker && String(s.speaker).trim()) uniq.add(String(s.speaker).trim());
    }
    return [...uniq].sort();
  }, [transcript]);

  const visibleClips = useMemo(() => clips.filter(c => {
    if (batchFilter !== 'all' && (c.batch_index || 1) !== batchFilter) return false;
    if (renderFilter === 'rendered' && c.render_status !== 'rendered') return false;
    if (renderFilter === 'not_rendered' && c.render_status === 'rendered') return false;
    if (speakerFilter !== 'all') {
      const hitsSpeaker = transcript.some(
        s => String(s.speaker || '').trim() === speakerFilter && s.end_sec > c.start_sec && s.start_sec < c.end_sec,
      );
      if (!hitsSpeaker) return false;
    }
    return true;
  }), [clips, batchFilter, renderFilter, speakerFilter, transcript]);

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

  const clipActions = createJobClipActions({
    job, runBusyAction, setClips, setErr, setNotice, errMsg, load, moreCount, setBatchFilter, setRenderFilter,
  });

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

  async function retryJob(
    stage?: string,
    opts?: { hermes_model?: string | null; hermes_reasoning?: HermesReasoningLevel },
  ) {
    if (!job) return;
    await runBusyAction('retry', async () => {
      const res = await retryJobRequest(job.id, stage, opts);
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
    job, stages, clips, visibleClips, transcript, hermesRuns, hermesCli, signals,
    loading, err, setErr, notice, setNotice, busyAction, batchFilter, setBatchFilter,
    renderFilter, setRenderFilter, speakerFilter, setSpeakerFilter, speakers,
    moreCount, setMoreCount, stats, untrained, load,
    ...clipActions,
    pauseJob, resumeJob, retryJob, rescoreClips, cancelJob, removeJob,
  };
}
