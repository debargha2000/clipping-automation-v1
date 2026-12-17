import { useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileText,
  Film,
  Loader2,
  RefreshCw,
  Save,
  Sliders,
  ThumbsDown,
  ThumbsUp,
  Upload,
} from 'lucide-react';
import { areTrimBoundsDirty, clipStatusBadgeClass, type Clip } from '../../lib/api';
import { useSwipeGesture } from '../../hooks/useSwipeGesture';
import { ClipMediaPane } from './card/ClipMediaPane';
import { ClipTrimControls } from './card/ClipTrimControls';

export function ClipCard({
  jobId,
  clip,
  selected = false,
  canAdjustCrop = false,
  maxDurationSec,
  rerendering,
  onUpdate,
  onReject,
  onRerender,
  onFeedback,
  onStudio,
}: {
  jobId: string;
  clip: Clip;
  selected?: boolean;
  canAdjustCrop?: boolean;
  maxDurationSec: number;
  rerendering: boolean;
  onUpdate: (p: Partial<Clip>) => void;
  onReject: () => void;
  onRerender: (draft: { hook: string; caption: string; start_sec?: number; end_sec?: number }) => void;
  onFeedback: () => void;
  onStudio?: () => void;
}) {
  const [prevKey, setPrevKey] = useState(`${clip.hook}|${clip.caption}|${clip.start_sec}|${clip.end_sec}|${clip.framing_x ?? 'auto'}`);
  const [hook, setHook] = useState(clip.hook);
  const [caption, setCaption] = useState(clip.caption);
  const [startSec, setStartSec] = useState(clip.start_sec);
  const [endSec, setEndSec] = useState(clip.end_sec);
  const [framingX, setFramingX] = useState<number | null>(clip.framing_x ?? null);
  const [previewSource, setPreviewSource] = useState(false);

  const curKey = `${clip.hook}|${clip.caption}|${clip.start_sec}|${clip.end_sec}|${clip.framing_x ?? 'auto'}`;
  if (curKey !== prevKey) {
    setPrevKey(curKey);
    setHook(clip.hook);
    setCaption(clip.caption);
    setStartSec(clip.start_sec);
    setEndSec(clip.end_sec);
    setFramingX(clip.framing_x ?? null);
  }

  const trimDirty = areTrimBoundsDirty(clip, startSec, endSec);
  const framingDirty = framingX !== (clip.framing_x ?? null);
  const dirty = hook !== clip.hook || caption !== clip.caption || trimDirty || framingDirty;
  const changedFields = [trimDirty ? 'trim' : null, framingDirty ? 'crop' : null, hook !== clip.hook || caption !== clip.caption ? 'text' : null].filter(Boolean);
  const safeMaxDur = maxDurationSec > 0 ? maxDurationSec : Math.max(clip.end_sec, 60);
  const triggerRender = () => onRerender({ hook, caption, start_sec: startSec, end_sec: endSec });
  const canRenderNow = clip.render_status === 'not_rendered' || clip.render_status === 'failed';
  const qualityWarnings = (clip.render_check?.qualityWarnings || []).filter(Boolean);
  const swipeHandlers = useSwipeGesture({
    onSwipeRight: () => onUpdate({ status: 'approved' }),
    onSwipeLeft: onReject,
  });

  return (
    <div {...swipeHandlers} className={`card overflow-hidden flex flex-col ${selected ? 'ring-2 ring-[var(--color-accent)]' : ''}`}>
      <ClipMediaPane
        jobId={jobId}
        clip={clip}
        startSec={startSec}
        endSec={endSec}
        rerendering={rerendering}
        previewSource={previewSource}
        onEnablePreview={() => setPreviewSource(true)}
        onTriggerRender={triggerRender}
      />

      <div className="p-4 flex-1 flex flex-col gap-3 min-w-0">
        <div className="flex flex-wrap gap-1 items-center">
          <span className="chip bg-[#111924] text-[var(--color-accent-2)] border border-[var(--color-line)]">
            B{clip.batch_index || 1}
          </span>
          {clip.tags.map(t => (
            <span key={t} className="chip bg-[#141821] text-[var(--color-ink-dim)] border border-[var(--color-line)]">#{t}</span>
          ))}
          {clip.render_check?.encoderUsed && (
            <span className="chip bg-[#101620] text-[var(--color-ink-mute)] border border-[var(--color-line)]" title={`Encoded with ${clip.render_check.encoderUsed}`}>
              {clip.render_check.encoderUsed.replace('h264_', '').toUpperCase()}
            </span>
          )}
          <span className={`chip border ml-auto shrink-0 ${clipStatusBadgeClass(clip.status)}`}>{clip.status}</span>
        </div>

        <div className="bg-[#0d1016] border border-[#1f2430] rounded-lg p-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 mono text-[10px] uppercase tracking-wider text-[var(--color-ink-mute)] mb-1">
            <span>selection rationale</span>
            <span>
              base {clip.base_score} {clip.feedback_boost >= 0 ? `+${clip.feedback_boost}` : clip.feedback_boost} hermes
            </span>
          </div>
          <div className="text-[var(--color-ink-dim)] leading-relaxed break-words">{clip.rationale}</div>
          {clip.rejection_reason && (
            <div className="text-[var(--color-danger)] mt-1 mono break-words">Rejection note: {clip.rejection_reason}</div>
          )}
        </div>

        {qualityWarnings.length > 0 && (
          <div role="status" aria-label="Quality warnings" className="rounded-lg border border-[var(--color-warn)]/40 bg-[var(--color-warn)]/5 p-2.5 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-[var(--color-warn)]">
              <AlertTriangle size={13} /> Quality warning · inspect before export
            </div>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-[var(--color-ink-dim)]">
              {qualityWarnings.map((warning, index) => <li key={`${clip.id}-warning-${index}`}>{warning}</li>)}
            </ul>
          </div>
        )}

        <ClipTrimControls
          startSec={startSec}
          endSec={endSec}
          maxDurationSec={safeMaxDur}
          onStartChange={setStartSec}
          onEndChange={setEndSec}
        />

        {canAdjustCrop && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)]">
              <label htmlFor={`crop-focus-${clip.id}`}>Horizontal crop focus</label>
              <span>{framingX == null ? 'Auto' : `${Math.round(framingX * 100)}%`}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-[var(--color-ink-mute)]">Left</span>
              <input
                id={`crop-focus-${clip.id}`}
                aria-label="Horizontal crop focus"
                type="range"
                min="0"
                max="100"
                step="1"
                value={Math.round((framingX ?? 0.5) * 100)}
                onChange={event => setFramingX(Number(event.target.value) / 100)}
                className="w-full accent-[var(--color-accent)]"
              />
              <span className="text-[10px] text-[var(--color-ink-mute)]">Right</span>
              <button type="button" className="btn btn-ghost text-[10px] py-1 px-2" onClick={() => setFramingX(null)}>Auto</button>
            </div>
            <p className="text-[10px] text-[var(--color-ink-mute)]">Manual focus overrides speaker tracking for this clip; save and render to preview.</p>
          </div>
        )}

        <div>
          <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mb-1">hook</div>
          <input className="inp" value={hook} onChange={e => setHook(e.target.value)} />
        </div>
        <div>
          <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mb-1">caption</div>
          <textarea className="inp min-h-[64px]" value={caption} onChange={e => setCaption(e.target.value)} />
        </div>

        <div className="mt-auto space-y-2.5 pt-1">
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--color-line)]">
            <button className="btn btn-ghost text-xs py-1.5 px-2.5" onClick={() => onUpdate({ status: 'approved' })}>
              <ThumbsUp size={13} /> Approve
            </button>
            <button className="btn btn-ghost text-xs py-1.5 px-2.5" onClick={onReject}>
              <ThumbsDown size={13} /> Reject
            </button>
            {dirty ? (
              <button
                className="btn btn-primary text-xs py-1.5 px-2.5 ml-auto"
                onClick={() => onUpdate({
                  hook,
                  caption,
                  ...(trimDirty ? { start_sec: startSec, end_sec: endSec } : {}),
                  ...(framingDirty ? { framing_x: framingX } : {}),
                })}
              >
                <Save size={13} /> Save {changedFields.join(' & ')}
              </button>
            ) : (
              <button className="btn btn-ghost text-xs py-1.5 px-2.5 ml-auto" onClick={onFeedback}>
                <Upload size={13} /> Metrics
              </button>
            )}
          </div>

          {(clip.render_status === 'rendered' || canRenderNow) && (
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--color-line)]">
              {clip.render_status === 'rendered' ? (
                <a className="btn btn-primary text-xs py-1.5 px-2.5" href={`/api/clips/${clip.id}/download`}>
                  <Download size={13} /> MP4
                </a>
              ) : (
                <button className="btn btn-primary text-xs py-1.5 px-2.5" disabled={rerendering} onClick={triggerRender}>
                  {rerendering ? <Loader2 size={13} className="animate-spin" /> : <Film size={13} />}
                  {clip.render_status === 'failed' ? 'Retry 9:16 render' : 'Render 9:16 MP4'}
                </button>
              )}
              <a className="btn btn-ghost text-xs py-1.5 px-2.5" href={`/api/clips/${clip.id}/subtitles`}>
                <FileText size={13} /> SRT
              </a>
              {onStudio && (
                <button type="button" className="btn btn-ghost text-xs py-1.5 px-2.5" onClick={onStudio} title="Caption style, Brand Kit, B-Roll overlays, Voice-Over &amp; Comments">
                  <Sliders size={13} /> Studio
                </button>
              )}
              {clip.render_status === 'rendered' ? (
                <button
                  className="btn btn-ghost text-xs py-1.5 px-2.5 ml-auto"
                  disabled={rerendering}
                  onClick={triggerRender}
                  title="Save any text/trim edits and re-burn hook & captions into MP4"
                >
                  {rerendering ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Re-render
                </button>
              ) : previewSource && (
                <button type="button" className="btn btn-ghost text-xs py-1.5 px-2.5 ml-auto" onClick={() => setPreviewSource(false)}>
                  Close preview
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
