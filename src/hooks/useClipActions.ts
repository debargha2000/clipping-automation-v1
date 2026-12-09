import type { Dispatch, SetStateAction } from 'react';
import {
  areTrimBoundsDirty,
  bulkTriageClipsRequest,
  createManualClipRequest,
  generateMoreClipsRequest,
  importFeedbackBatchRequest,
  renderClipRequest,
  renderClipsBatchRequest,
  updateClipRequest,
  updateTranscriptSegmentRequest,
  type Clip,
  type DiscoveryMode,
  type Job,
  type ManualClipInput,
  type RenderBatchScope,
  type RenderFilter,
  type TranscriptSegment,
} from '../lib/api';

type RunBusyFn = (actionKey: string, task: () => Promise<void>, opts?: { reloadOnError?: boolean }) => Promise<void>;

export function createJobClipActions({
  job,
  runBusyAction,
  setClips,
  setErr,
  setNotice,
  errMsg,
  load,
  moreCount,
  setBatchFilter,
  setRenderFilter,
}: {
  job: Job | null;
  runBusyAction: RunBusyFn;
  setClips: Dispatch<SetStateAction<Clip[]>>;
  setErr: Dispatch<SetStateAction<string | null>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
  errMsg: (e: unknown) => string;
  load: () => Promise<void>;
  moreCount: number;
  setBatchFilter: Dispatch<SetStateAction<number | 'all'>>;
  setRenderFilter: Dispatch<SetStateAction<RenderFilter>>;
}) {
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

  async function updateTranscriptSegment(segment: TranscriptSegment, text: string): Promise<boolean> {
    if (!job) return false;
    let ok = false;
    await runBusyAction('transcript-edit', async () => {
      const res = await updateTranscriptSegmentRequest(job.id, segment.id, text);
      ok = true;
      setNotice(res.invalidatedClipIds.length > 0
        ? `Transcript updated; ${res.invalidatedClipIds.length} rendered clip(s) overlapping this segment need re-rendering.`
        : 'Transcript segment updated.');
    });
    return ok;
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
      setNotice(res.queued > 0 ? `Queued ${res.queued} clip(s) for parallel 9:16 MP4 rendering…` : 'No unrendered clips matched that selection.');
    });
  }

  async function bulkTriage(action: 'approve_top_n' | 'reject_below', opts: { count?: number; min_score?: number }) {
    if (!job) return;
    await runBusyAction(`triage:${action}`, async () => {
      const res = await bulkTriageClipsRequest(job.id, action, opts);
      setNotice(res.changed > 0
        ? `Updated ${res.changed} clip(s) to ${res.status} (${res.learningUpdates} Hermes weight updates).`
        : 'No pending clips matched that triage rule.');
    });
  }

  async function importMetrics(items: Array<Record<string, unknown>>) {
    if (!job || items.length === 0) return;
    await runBusyAction('import-metrics', async () => {
      const res = await importFeedbackBatchRequest({ job_id: job.id, items });
      setNotice(`Imported ${res.imported} metric record(s) and updated ${res.updates} Hermes weights.`);
    });
  }

  return {
    updateClip,
    updateTranscriptSegment,
    rerenderClip,
    createManualClip,
    generateMoreClips,
    renderClipsBatchScope,
    bulkTriage,
    importMetrics,
  };
}
