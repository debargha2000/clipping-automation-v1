import { useState } from 'react';
import {
  Download,
  FileText,
  Film,
  Loader2,
  RefreshCw,
  Save,
  ThumbsDown,
  ThumbsUp,
  Upload,
} from 'lucide-react';
import { areTrimBoundsDirty, clipStatusBadgeClass, type Clip } from '../../lib/api';
import { ClipMediaPane } from './card/ClipMediaPane';
import { ClipTrimControls } from './card/ClipTrimControls';

export function ClipCard({
  jobId,
  clip,
  selected = false,
  maxDurationSec,
  rerendering,
  onUpdate,
  onReject,
  onRerender,
  onFeedback,
}: {
  jobId: string;
  clip: Clip;
  selected?: boolean;
  maxDurationSec: number;
  rerendering: boolean;
  onUpdate: (p: Partial<Clip>) => void;
  onReject: () => void;
  onRerender: (draft: { hook: string; caption: string; start_sec?: number; end_sec?: number }) => void;
  onFeedback: () => void;
}) {
  const [prevKey, setPrevKey] = useState(`${clip.hook}|${clip.caption}|${clip.start_sec}|${clip.end_sec}`);
  const [hook, setHook] = useState(clip.hook);
  const [caption, setCaption] = useState(clip.caption);
  const [startSec, setStartSec] = useState(clip.start_sec);
  const [endSec, setEndSec] = useState(clip.end_sec);
  const [previewSource, setPreviewSource] = useState(false);

  const curKey = `${clip.hook}|${clip.caption}|${clip.start_sec}|${clip.end_sec}`;
  if (curKey !== prevKey) {
    setPrevKey(curKey);
    setHook(clip.hook);
    setCaption(clip.caption);
    setStartSec(clip.start_sec);
    setEndSec(clip.end_sec);
  }

  const trimDirty = areTrimBoundsDirty(clip, startSec, endSec);
  const dirty = hook !== clip.hook || caption !== clip.caption || trimDirty;
  const safeMaxDur = maxDurationSec > 0 ? maxDurationSec : Math.max(clip.end_sec, 60);
  const triggerRender = () => onRerender({ hook, caption, start_sec: startSec, end_sec: endSec });
  const canRenderNow = clip.render_status === 'not_rendered' || clip.render_status === 'failed';

  return (
    <div className={`card overflow-hidden flex flex-col ${selected ? 'ring-2 ring-[var(--color-accent)]' : ''}`}>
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

      <div className="p-4 flex-1 flex flex-col gap-3">
        <div className="flex flex-wrap gap-1 items-center">
          <span className="chip bg-[#111924] text-[var(--color-accent-2)] border border-[var(--color-line)]">
            B{clip.batch_index || 1}
          </span>
          {clip.tags.map(t => (
            <span key={t} className="chip bg-[#141821] text-[var(--color-ink-dim)] border border-[var(--color-line)]">#{t}</span>
          ))}
          <span className={`chip border ml-auto ${clipStatusBadgeClass(clip.status)}`}>{clip.status}</span>
        </div>

        <div className="bg-[#0d1016] border border-[#1f2430] rounded-lg p-2.5 text-xs">
          <div className="flex items-center justify-between mono text-[10px] uppercase tracking-wider text-[var(--color-ink-mute)] mb-1">
            <span>selection rationale</span>
            <span>
              base {clip.base_score} {clip.feedback_boost >= 0 ? `+${clip.feedback_boost}` : clip.feedback_boost} hermes
            </span>
          </div>
          <div className="text-[var(--color-ink-dim)] leading-relaxed">{clip.rationale}</div>
          {clip.rejection_reason && (
            <div className="text-[var(--color-danger)] mt-1 mono">Rejection note: {clip.rejection_reason}</div>
          )}
        </div>

        <ClipTrimControls
          startSec={startSec}
          endSec={endSec}
          maxDurationSec={safeMaxDur}
          onStartChange={setStartSec}
          onEndChange={setEndSec}
        />

        <div>
          <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mb-1">hook</div>
          <input className="inp" value={hook} onChange={e => setHook(e.target.value)} />
        </div>
        <div>
          <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mb-1">caption</div>
          <textarea className="inp min-h-[64px]" value={caption} onChange={e => setCaption(e.target.value)} />
        </div>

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
              onClick={() => onUpdate({ hook, caption, ...(trimDirty ? { start_sec: startSec, end_sec: endSec } : {}) })}
            >
              <Save size={13} /> Save {trimDirty ? 'trim & text' : 'text'}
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
  );
}
