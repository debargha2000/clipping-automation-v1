import { useEffect, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { toneChipClass, type ToneKind } from '../../lib/format';
import { Field } from './Field';

export function LoadingCard({ message }: { message: string }) {
  return (
    <div className="card p-10 text-center mono text-xs text-[var(--color-ink-mute)]">
      <Loader2 className="animate-spin inline mr-2" size={14} /> {message}
    </div>
  );
}

export function StatusChip({
  tone,
  className = '',
  title,
  children,
}: {
  tone: ToneKind;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span title={title} className={`chip border ${toneChipClass(tone)} ${className}`.trim()}>
      {children}
    </span>
  );
}

export function StatCard({
  label,
  value,
  variant = 'card',
  valueClassName = 'text-[var(--color-ink)]',
}: {
  label: string;
  value: string | number;
  variant?: 'card' | 'compact' | 'inline';
  valueClassName?: string;
}) {
  if (variant === 'inline') {
    return (
      <div>
        <div className={`serif text-2xl ${valueClassName}`}>{value}</div>
        <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mt-0.5">{label}</div>
      </div>
    );
  }
  if (variant === 'compact') {
    return (
      <div className="bg-[#0d1016] border border-[var(--color-line)] rounded-lg p-3">
        <div className="mono text-[10px] uppercase text-[var(--color-ink-mute)]">{label}</div>
        <div className={`text-sm mt-1 ${valueClassName}`}>{value}</div>
      </div>
    );
  }
  return (
    <div className="card bg-[var(--color-panel-2)] p-4 min-w-0">
      <div className={`serif text-2xl sm:text-3xl ${valueClassName} break-words`}>{value}</div>
      <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mt-1">{label}</div>
    </div>
  );
}

export function ProgressBar({
  pct,
  colorClass = 'bg-[var(--color-accent)]',
  className = 'h-1.5',
}: {
  pct: number;
  colorClass?: string;
  className?: string;
}) {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div className={`${className} w-full rounded-full bg-[#141821] overflow-hidden`}>
      <div className={`h-full transition-all duration-300 ${colorClass}`} style={{ width: `${clamped}%` }} />
    </div>
  );
}

export function ModalDialog({
  maxWidth = 'max-w-md',
  onClose,
  children,
}: {
  maxWidth?: 'max-w-md' | 'max-w-lg' | 'max-w-2xl';
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div className={`card w-full ${maxWidth} p-5 sm:p-6 max-h-[90vh] overflow-y-auto`} onClick={e => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

export function RangeField({
  label,
  hint,
  min,
  max,
  step = 1,
  value,
  valueLabel,
  ticks,
  onChange,
}: {
  label: string;
  hint?: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  valueLabel?: string;
  ticks?: [string, string, string];
  onChange: (next: number) => void;
}) {
  return (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-3">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={e => onChange(parseInt(e.target.value, 10))}
          className="flex-1 w-full accent-[var(--color-accent)]"
        />
        {valueLabel && <span className="mono text-sm w-16 text-right">{valueLabel}</span>}
      </div>
      {ticks && (
        <div className="flex justify-between text-[10px] mono text-[var(--color-ink-mute)] mt-1">
          <span>{ticks[0]}</span>
          <span>{ticks[1]}</span>
          <span>{ticks[2]}</span>
        </div>
      )}
    </Field>
  );
}
