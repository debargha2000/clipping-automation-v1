function TrimBoundInput({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (next: number) => void;
}) {
  const clamp = (raw: number) => Number(Math.min(max, Math.max(min, raw)).toFixed(2));
  return (
    <div>
      <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mb-1">{label}</div>
      <div className="flex items-center gap-1">
        <button type="button" className="btn btn-ghost text-[10px] px-1.5 py-1 shrink-0" onClick={() => onChange(clamp(value - 1))}>-1s</button>
        <input
          type="number"
          step="0.2"
          min={min}
          max={max}
          value={value}
          onChange={e => onChange(clamp(Number(e.target.value) || 0))}
          className="inp py-1 px-1.5 text-xs flex-1 min-w-0"
        />
        <button type="button" className="btn btn-ghost text-[10px] px-1.5 py-1 shrink-0" onClick={() => onChange(clamp(value + 1))}>+1s</button>
      </div>
    </div>
  );
}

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
  return (
    <div className="grid grid-cols-2 gap-2 text-xs">
      <TrimBoundInput label="start (s)" value={startSec} min={0} max={Math.max(0, endSec - 2)} onChange={onStartChange} />
      <TrimBoundInput label="end (s)" value={endSec} min={startSec + 2} max={maxDurationSec} onChange={onEndChange} />
    </div>
  );
}
