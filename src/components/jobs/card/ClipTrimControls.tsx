export function ClipTrimControls({
  startSec,
  endSec,
  maxDurationSec,
  onStartChange,
  onEndChange,
}: {
  startSec: number;
  endSec: number;
  maxDurationSec: number;
  onStartChange: (next: number) => void;
  onEndChange: (next: number) => void;
}) {
  const nudgeStart = (delta: number) => {
    onStartChange(Number(Math.max(0, Math.min(endSec - 2, startSec + delta)).toFixed(2)));
  };
  const nudgeEnd = (delta: number) => {
    onEndChange(Number(Math.min(maxDurationSec, Math.max(startSec + 2, endSec + delta)).toFixed(2)));
  };

  return (
    <div className="grid grid-cols-2 gap-2 text-xs">
      <div>
        <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mb-1">start (s)</div>
        <div className="flex items-center gap-1">
          <button type="button" className="btn btn-ghost text-[10px] px-1.5 py-1" onClick={() => nudgeStart(-1)}>-1s</button>
          <input
            type="number"
            step="0.2"
            min={0}
            max={Math.max(0, endSec - 2)}
            value={startSec}
            onChange={e => onStartChange(Math.max(0, Math.min(endSec - 2, Number(e.target.value) || 0)))}
            className="inp py-1 px-1.5 text-xs flex-1 min-w-0"
          />
          <button type="button" className="btn btn-ghost text-[10px] px-1.5 py-1" onClick={() => nudgeStart(1)}>+1s</button>
        </div>
      </div>
      <div>
        <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mb-1">end (s)</div>
        <div className="flex items-center gap-1">
          <button type="button" className="btn btn-ghost text-[10px] px-1.5 py-1" onClick={() => nudgeEnd(-1)}>-1s</button>
          <input
            type="number"
            step="0.2"
            min={startSec + 2}
            max={maxDurationSec}
            value={endSec}
            onChange={e => onEndChange(Math.min(maxDurationSec, Math.max(startSec + 2, Number(e.target.value) || 0)))}
            className="inp py-1 px-1.5 text-xs flex-1 min-w-0"
          />
          <button type="button" className="btn btn-ghost text-[10px] px-1.5 py-1" onClick={() => nudgeEnd(1)}>+1s</button>
        </div>
      </div>
    </div>
  );
}
