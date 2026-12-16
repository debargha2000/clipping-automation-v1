import type { ReactNode } from 'react';

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 mb-2">
        <label className="text-sm text-[var(--color-ink)]">{label}</label>
        {hint && <span className="text-[10px] mono text-[var(--color-ink-mute)] uppercase tracking-wider">{hint}</span>}
      </div>
      {children}
    </div>
  );
}
