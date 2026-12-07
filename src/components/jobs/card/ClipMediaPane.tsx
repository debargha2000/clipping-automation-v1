import { useState } from 'react';
import { AlertTriangle, Clock, Film, Loader2, Play, RotateCcw, Scissors } from 'lucide-react';
import type { Clip } from '../../../lib/api';
import { ScoreRing } from '../../ui/ScoreRing';

export function ClipMediaPane({
  jobId,
  clip,
  startSec,
  endSec,
  rerendering,
  previewSource,
  onEnablePreview,
  onTriggerRender,
}: {
  jobId: string;
  clip: Clip;
  startSec: number;
  endSec: number;
  rerendering: boolean;
  previewSource: boolean;
  onEnablePreview: () => void;
  onTriggerRender: () => void;
}) {
  const isUnrendered = clip.render_status === 'not_rendered';
  const [mediaErrKey, setMediaErrKey] = useState<string | null>(null);
  const activeKey = clip.render_status === 'rendered'
    ? `rendered:${clip.render_url || ''}`
    : previewSource
      ? `src:${clip.id}:${startSec}:${endSec}`
      : '';
  const hasMediaErr = Boolean(activeKey) && mediaErrKey === activeKey;

  return (
    <div className="relative aspect-[9/16] max-h-[360px] bg-[#060709] border-b border-[var(--color-line)] overflow-hidden flex items-center justify-center">
      {clip.render_status === 'rendered' && clip.render_url && !hasMediaErr ? (
        <video
          key={clip.render_url}
          src={clip.render_url}
          controls
          playsInline
          preload="metadata"
          onError={() => setMediaErrKey(activeKey)}
          className="w-full h-full object-contain bg-black"
        />
      ) : clip.render_status === 'rendering' || rerendering ? (
        <div className="p-6 text-center space-y-2">
          <Loader2 size={24} className="mx-auto animate-spin text-[var(--color-warn)]" />
          <div className="mono text-xs text-[var(--color-warn)]">Rendering 9:16 MP4…</div>
        </div>
      ) : hasMediaErr && clip.render_status === 'rendered' ? (
        <div className="p-5 text-center space-y-3 max-w-[260px]">
          <AlertTriangle size={22} className="mx-auto text-[var(--color-danger)]" />
          <div className="mono text-xs text-[var(--color-danger)]">Rendered MP4 failed to load in browser.</div>
          <div className="flex flex-col gap-2 pt-1">
            <button type="button" className="btn btn-primary text-xs py-1.5 px-3 justify-center" disabled={rerendering} onClick={onTriggerRender}>
              <RotateCcw size={13} /> Re-render 9:16 MP4
            </button>
            <button type="button" className="btn btn-ghost text-xs py-1 px-3 justify-center" onClick={() => setMediaErrKey(null)}>
              <Play size={12} /> Retry playback
            </button>
          </div>
        </div>
      ) : previewSource && !hasMediaErr ? (
        <video
          key={`src:${clip.id}:${startSec}:${endSec}`}
          src={`/api/jobs/${jobId}/source#t=${startSec.toFixed(2)},${endSec.toFixed(2)}`}
          controls
          autoPlay
          playsInline
          preload="metadata"
          onError={() => setMediaErrKey(activeKey)}
          className="w-full h-full object-contain bg-black"
        />
      ) : previewSource && hasMediaErr ? (
        <div className="p-5 text-center space-y-3 max-w-[260px]">
          <AlertTriangle size={22} className="mx-auto text-[var(--color-danger)]" />
          <div className="mono text-xs text-[var(--color-danger)]">Raw source preview unavailable in browser; render 9:16 MP4 instead.</div>
          <div className="flex flex-col gap-2 pt-1">
            <button type="button" className="btn btn-primary text-xs py-1.5 px-3 justify-center" disabled={rerendering} onClick={onTriggerRender}>
              <Film size={13} /> Render 9:16 MP4
            </button>
            <button type="button" className="btn btn-ghost text-xs py-1 px-3 justify-center" onClick={() => setMediaErrKey(null)}>
              <RotateCcw size={12} /> Retry preview
            </button>
          </div>
        </div>
      ) : (
        <div className="p-5 text-center space-y-3 max-w-[260px]">
          {clip.render_status === 'failed' ? (
            <>
              <AlertTriangle size={22} className="mx-auto text-[var(--color-danger)]" />
              <div className="mono text-xs text-[var(--color-danger)]">{clip.error_message || 'Render failed'}</div>
              <div className="flex flex-col gap-2 pt-1">
                <button type="button" className="btn btn-primary text-xs py-1.5 px-3 justify-center" disabled={rerendering} onClick={onTriggerRender}>
                  <RotateCcw size={13} /> Retry render
                </button>
                <button type="button" className="btn btn-ghost text-xs py-1 px-3 justify-center" onClick={onEnablePreview}>
                  <Play size={12} /> Preview raw segment
                </button>
              </div>
            </>
          ) : isUnrendered ? (
            <>
              <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-accent-2)]">
                on-demand reel · ready
              </div>
              {clip.excerpt && (
                <p className="text-xs text-[var(--color-ink-dim)] leading-relaxed line-clamp-5 italic">
                  “{clip.excerpt}”
                </p>
              )}
              <div className="flex flex-col gap-2 pt-1">
                <button
                  type="button"
                  className="btn btn-primary text-xs py-1.5 px-3 justify-center"
                  disabled={rerendering}
                  onClick={onTriggerRender}
                >
                  <Film size={13} /> Render 9:16 MP4
                </button>
                <button
                  type="button"
                  className="btn btn-ghost text-xs py-1 px-3 justify-center"
                  onClick={onEnablePreview}
                >
                  <Play size={12} /> Preview raw segment
                </button>
              </div>
            </>
          ) : (
            <>
              <Clock size={22} className="mx-auto text-[var(--color-ink-mute)]" />
              <div className="mono text-xs text-[var(--color-ink-mute)]">Queued for 9:16 render…</div>
            </>
          )}
        </div>
      )}

      <div className="absolute top-3 left-3 pointer-events-none flex gap-1.5">
        <span className="chip bg-black/70 backdrop-blur-sm text-white border-white/10">
          <Scissors size={10} /> {clip.start_label} – {clip.end_label} ({(endSec - startSec).toFixed(1)}s)
        </span>
        {(clip.batch_index ?? 1) > 1 && (
          <span className="chip bg-black/70 backdrop-blur-sm text-[var(--color-accent-2)] border-white/10">
            B{clip.batch_index}
          </span>
        )}
      </div>
      <div className="absolute top-3 right-3 pointer-events-none">
        <ScoreRing score={clip.score} />
      </div>
    </div>
  );
}
