import type { ReactNode } from 'react';
import { useState } from 'react';
import { AlertTriangle, Clock, Film, Loader2, Play, RotateCcw, Scissors } from 'lucide-react';
import type { Clip } from '../../../lib/api';
import { ScoreRing } from '../../ui/ScoreRing';

function MediaErrorPane({
  message,
  primaryLabel,
  primaryIcon,
  primaryDisabled,
  onPrimary,
  secondaryLabel,
  secondaryIcon,
  onSecondary,
}: {
  message: string;
  primaryLabel: string;
  primaryIcon: ReactNode;
  primaryDisabled?: boolean;
  onPrimary: () => void;
  secondaryLabel: string;
  secondaryIcon: ReactNode;
  onSecondary: () => void;
}) {
  return (
    <>
      <AlertTriangle size={22} className="mx-auto text-[var(--color-danger)] shrink-0" />
      <div className="mono text-xs text-[var(--color-danger)] line-clamp-4 break-words" title={message}>{message}</div>
      <div className="flex flex-col gap-2 pt-1">
        <button type="button" className="btn btn-primary text-xs py-1.5 px-3 justify-center" disabled={primaryDisabled} onClick={onPrimary}>
          {primaryIcon} {primaryLabel}
        </button>
        <button type="button" className="btn btn-ghost text-xs py-1 px-3 justify-center" onClick={onSecondary}>
          {secondaryIcon} {secondaryLabel}
        </button>
      </div>
    </>
  );
}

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
  const [transcodePreview, setTranscodePreview] = useState(false);
  const activeKey = clip.render_status === 'rendered'
    ? `rendered:${clip.render_url || ''}`
    : previewSource
      ? `src:${clip.id}:${startSec}:${endSec}:${transcodePreview ? 'proxy' : 'raw'}`
      : '';
  const hasMediaErr = Boolean(activeKey) && mediaErrKey === activeKey;

  const renderVideo = (key: string, src: string, autoPlay = false, onVideoError?: () => void) => (
    <video
      key={key}
      src={src}
      controls
      autoPlay={autoPlay}
      playsInline
      preload="metadata"
      onError={onVideoError || (() => setMediaErrKey(activeKey))}
      className="w-full h-full object-contain bg-black"
    />
  );

  return (
    <div className="relative w-full h-[340px] sm:h-[360px] bg-[#060709] border-b border-[var(--color-line)] overflow-hidden flex items-center justify-center">
      {clip.render_status === 'rendered' && clip.render_url && !hasMediaErr ? (
        renderVideo(clip.render_url, clip.render_url)
      ) : clip.render_status === 'rendering' || rerendering ? (
        <div className="w-full h-full pt-[72px] pb-4 px-5 flex flex-col items-center justify-center text-center">
          <div className="space-y-2 my-auto">
            <Loader2 size={24} className="mx-auto animate-spin text-[var(--color-warn)]" />
            <div className="mono text-xs text-[var(--color-warn)]">Rendering 9:16 MP4…</div>
          </div>
        </div>
      ) : hasMediaErr && clip.render_status === 'rendered' ? (
        <div className="w-full h-full pt-[72px] pb-4 px-5 flex flex-col items-center text-center overflow-y-auto">
          <div className="w-full max-w-[260px] space-y-3 my-auto">
            <MediaErrorPane
              message="Rendered MP4 failed to load in browser."
              primaryLabel="Re-render 9:16 MP4"
              primaryIcon={<RotateCcw size={13} />}
              primaryDisabled={rerendering}
              onPrimary={onTriggerRender}
              secondaryLabel="Retry playback"
              secondaryIcon={<Play size={12} />}
              onSecondary={() => setMediaErrKey(null)}
            />
          </div>
        </div>
      ) : previewSource && !hasMediaErr ? (
        transcodePreview
          ? renderVideo(`proxy:${clip.id}`, `/api/clips/${clip.id}/preview`, true)
          : renderVideo(
              `raw:${clip.id}:${startSec}:${endSec}`,
              `/api/jobs/${jobId}/source#t=${startSec.toFixed(2)},${endSec.toFixed(2)}`,
              true,
              () => setTranscodePreview(true),
            )
      ) : previewSource && hasMediaErr ? (
        <div className="w-full h-full pt-[72px] pb-4 px-5 flex flex-col items-center text-center overflow-y-auto">
          <div className="w-full max-w-[260px] space-y-3 my-auto">
            <MediaErrorPane
              message="Preview stream unavailable; render 9:16 MP4 instead."
              primaryLabel="Render 9:16 MP4"
              primaryIcon={<Film size={13} />}
              primaryDisabled={rerendering}
              onPrimary={onTriggerRender}
              secondaryLabel="Retry preview"
              secondaryIcon={<RotateCcw size={12} />}
              onSecondary={() => { setTranscodePreview(false); setMediaErrKey(null); }}
            />
          </div>
        </div>
      ) : (
        <div className="w-full h-full pt-[72px] pb-4 px-5 flex flex-col items-center text-center overflow-y-auto">
          <div className="w-full max-w-[260px] space-y-3 my-auto">
            {clip.render_status === 'failed' ? (
              <MediaErrorPane
                message={clip.error_message || 'Render failed'}
                primaryLabel="Retry render"
                primaryIcon={<RotateCcw size={13} />}
                primaryDisabled={rerendering}
                onPrimary={onTriggerRender}
                secondaryLabel="Preview raw segment"
                secondaryIcon={<Play size={12} />}
                onSecondary={onEnablePreview}
              />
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
        </div>
      )}

      <div className="absolute top-3 left-3 right-16 pointer-events-none flex flex-wrap gap-1.5 items-center">
        <span className="chip bg-black/75 backdrop-blur-sm text-white border-white/10 truncate">
          <Scissors size={10} className="shrink-0" /> {clip.start_label} – {clip.end_label} ({(endSec - startSec).toFixed(1)}s)
        </span>
        {(clip.batch_index ?? 1) > 1 && (
          <span className="chip bg-black/75 backdrop-blur-sm text-[var(--color-accent-2)] border-white/10 shrink-0">
            B{clip.batch_index}
          </span>
        )}
      </div>
      <div className="absolute top-3 right-3 pointer-events-none shrink-0">
        <ScoreRing score={clip.score} />
      </div>
    </div>
  );
}
