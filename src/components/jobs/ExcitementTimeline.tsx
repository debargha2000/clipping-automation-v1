import { useState } from 'react';
import { Activity, Loader2, Plus, Scissors, Sparkles } from 'lucide-react';
import type { SignalOverview } from '../../lib/api';

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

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
  onCreateClip: (input: { start_sec?: number; end_sec?: number; peak_sec?: number }) => void;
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
          {signals.hasAudio && (
            <span className="chip bg-[#111a0f] border border-[#1e3515] text-[var(--color-accent)]">Audio Z + Onset</span>
          )}
          {signals.hasVisual && (
            <span className="chip bg-[#111924] border border-[var(--color-line)] text-[var(--color-accent-2)]">FFmpeg scdet</span>
          )}
          {signals.hasHeatmap && (
            <span className="chip bg-[#1d1706] border border-[#3a2d0b] text-[var(--color-warn)]">VOD Heatmap</span>
          )}
        </div>
      </div>

      {/* Curve Histogram + Detected Hotspot Pins */}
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
                title={`${fmtClock((idx / signals.curve.length) * dur)} · excitement ${val.toFixed(2)}`}
              />
            );
          })}
        </div>
        <div className="flex justify-between mono text-[10px] text-[var(--color-ink-mute)] mt-1.5">
          <span>0:00</span>
          <span>{fmtClock(dur / 2)}</span>
          <span>{fmtClock(dur)}</span>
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
                className="text-left px-2.5 py-1.5 rounded-lg border border-[var(--color-line)] bg-[#0d1016] hover:border-[var(--color-accent)] transition-colors text-xs"
                title={h.reasons.join(' · ') || 'Signal hotspot'}
              >
                <span className="mono text-[var(--color-accent)]">{fmtClock(h.peak_sec)}</span>
                <span className="text-[var(--color-ink-dim)] ml-1.5">({h.peak_score})</span>
                {h.reasons[0] && (
                  <span className="text-[var(--color-ink-mute)] ml-1.5">· {h.reasons[0]}</span>
                )}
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
            onChange={e => setStartSec(Math.max(0, Number(e.target.value) || 0))}
            className="inp w-20 py-1 px-2 text-xs"
          />
          <span className="text-[var(--color-ink-mute)]">→</span>
          <input
            type="number"
            aria-label="Custom clip end seconds"
            step="0.5"
            min={2}
            max={dur}
            value={endSec}
            onChange={e => setEndSec(Math.min(dur, Number(e.target.value) || 0))}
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
