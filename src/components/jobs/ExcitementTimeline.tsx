import { useState } from 'react';
import { Activity, Loader2, Plus, Scissors, Sparkles } from 'lucide-react';
import { formatClock, type ManualClipInput, type SignalOverview } from '../../lib/api';
import { StatusChip } from '../ui/Primitives';

export function ExcitementTimeline({
  signals,
  durationSec,
  busy,
  canCreate,
  onCreateClip,
}: {
  signals: SignalOverview | null;
  durationSec: number | null;
  busy: boolean;
  canCreate: boolean;
  onCreateClip: (input: ManualClipInput) => void;
}) {
  const dur = Math.max(2, Number(durationSec) || 30);
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(() => Math.min(dur, 20));

  if (!signals || signals.curve.length === 0) return null;

  const maxVal = Math.max(1, ...signals.curve);

  return (
    <section className="card p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)]">
            multimodal excitement profile
          </div>
          <h2 className="serif text-2xl mt-1 flex items-center gap-2">
            <Activity size={18} className="text-[var(--color-accent)]" /> Peak &amp; Signal Timeline
          </h2>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {signals.hasAudio && <StatusChip tone="accent">Audio Z + Onset</StatusChip>}
          {signals.hasVisual && <StatusChip tone="cyan">FFmpeg scdet</StatusChip>}
          {signals.hasHeatmap && <StatusChip tone="warn">VOD Heatmap</StatusChip>}
        </div>
      </div>

      <div className="relative bg-[#07090d] border border-[var(--color-line)] rounded-lg p-3">
        <div className="relative h-20 flex items-end gap-[2px]">
          {signals.curve.map((val, idx) => {
            const pct = Math.max(6, Math.min(100, Math.round((val / maxVal) * 100)));
            const isHot = pct >= 68;
            return (
              <div
                key={idx}
                className="flex-1 rounded-t-sm transition-opacity hover:opacity-80"
                style={{
                  height: `${pct}%`,
                  background: isHot ? 'var(--color-accent)' : pct >= 42 ? 'var(--color-accent-2)' : '#252c3a',
                }}
                title={`${formatClock((idx / signals.curve.length) * dur)} · excitement ${val.toFixed(2)}`}
              />
            );
          })}
        </div>
        <div className="flex justify-between mono text-[10px] text-[var(--color-ink-mute)] mt-1.5">
          <span>0:00</span>
          <span>{formatClock(dur / 2)}</span>
          <span>{formatClock(dur)}</span>
        </div>
      </div>

      {signals.hotspots.length > 0 && (
        <div>
          <div className="mono text-[10px] uppercase tracking-wider text-[var(--color-ink-mute)] mb-2 flex items-center gap-1.5">
            <Sparkles size={11} className="text-[var(--color-accent)]" /> Top detected hotspots (click to add as a clip)
          </div>
          <div className="flex flex-wrap gap-2">
            {signals.hotspots.slice(0, 10).map(h => (
              <button
                key={`${h.peak_sec}-${h.start_sec}`}
                type="button"
                disabled={!canCreate || busy}
                onClick={() => onCreateClip({ start_sec: h.start_sec, end_sec: h.end_sec })}
                className="text-left px-2.5 py-1.5 rounded-lg border border-[var(--color-line)] bg-[#0d1016] hover:border-[var(--color-accent)] transition-colors text-xs max-w-full truncate"
                title={h.reasons.join(' · ') || 'Signal hotspot'}
              >
                <span className="mono text-[var(--color-accent)]">{formatClock(h.peak_sec)}</span>
                <span className="text-[var(--color-ink-dim)] ml-1.5">({h.peak_score})</span>
                {h.reasons[0] && <span className="text-[var(--color-ink-mute)] ml-1.5">· {h.reasons[0]}</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      {canCreate && (
        <div className="pt-2 border-t border-[var(--color-line)] flex flex-wrap items-center gap-2 text-xs">
          <Scissors size={13} className="text-[var(--color-ink-mute)]" />
          <span className="mono text-[var(--color-ink-dim)]">Custom cut:</span>
          <input
            type="number"
            aria-label="Custom clip start seconds"
            step="0.5"
            min={0}
            max={Math.max(0, dur - 2)}
            value={startSec}
            onChange={e => {
              const nextStart = Math.max(0, Math.min(dur - 2, Number(e.target.value) || 0));
              setStartSec(nextStart);
              if (endSec < nextStart + 2) setEndSec(Math.min(dur, nextStart + 2));
            }}
            className="inp w-20 py-1 px-2 text-xs"
          />
          <span className="text-[var(--color-ink-mute)]">→</span>
          <input
            type="number"
            aria-label="Custom clip end seconds"
            step="0.5"
            min={Math.min(dur, startSec + 2)}
            max={dur}
            value={endSec}
            onChange={e => setEndSec(Math.min(dur, Math.max(startSec + 2, Number(e.target.value) || 0)))}
            className="inp w-20 py-1 px-2 text-xs"
          />
          <span className="mono text-[var(--color-ink-mute)]">sec</span>
          <button
            type="button"
            className="btn btn-ghost text-xs py-1 px-2.5"
            disabled={busy}
            onClick={() => onCreateClip({ start_sec: startSec, end_sec: endSec })}
          >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
            Add clip at window
          </button>
        </div>
      )}
    </section>
  );
}
