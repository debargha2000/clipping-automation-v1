import { CheckCheck, Sparkles, ThumbsDown, Upload } from 'lucide-react';
import type { ChangeEvent } from 'react';
import { useRef } from 'react';

function parseCsvFeedback(text: string): Array<Record<string, unknown>> {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map(h => h.trim().toLowerCase());
  const rows: Array<Record<string, unknown>> = [];
  for (const line of lines.slice(1)) {
    const cols = line.split(',').map(c => c.trim().replace(/^"|"$/g, ''));
    const obj: Record<string, unknown> = {};
    headers.forEach((h, i) => {
      if (cols[i] !== undefined && cols[i] !== '') obj[h] = cols[i];
    });
    rows.push(obj);
  }
  return rows;
}

export function ClipTriageBar({
  pendingCount,
  untrained,
  busyAction,
  onBulkApproveTop,
  onBulkRejectBelow,
  onImportMetrics,
}: {
  pendingCount: number;
  untrained: boolean;
  busyAction: string | null;
  onBulkApproveTop: (n: number) => void;
  onBulkRejectBelow: (floor: number) => void;
  onImportMetrics: (items: Array<Record<string, unknown>>) => void;
}) {
  const fileRef = useRef<HTMLInputElement | null>(null);

  async function handleFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const raw = await file.text();
    const trimmed = raw.trim();
    const items = trimmed.startsWith('[') || trimmed.startsWith('{')
      ? (() => {
          const parsed = JSON.parse(trimmed);
          return Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : [];
        })()
      : parseCsvFeedback(raw);
    onImportMetrics(items);
  }

  return (
    <div className="space-y-2.5 mb-5">
      {untrained && (
        <div className="rounded-xl border border-[#2c3a25] bg-[#121a10] px-4 py-2.5 text-xs mono flex flex-wrap items-center justify-between gap-2 text-[var(--color-ink-dim)]">
          <span className="flex items-center gap-2">
            <Sparkles size={13} className="text-[var(--color-accent)] shrink-0" />
            Hermes feedback memory is untrained (0 samples) — approve/reject 5+ clips to personalize ranking.
          </span>
          <span className="text-[var(--color-ink-mute)]">Keys: J/K select · A approve · R reject</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {pendingCount > 0 && (
          <>
            <button
              type="button"
              className="btn btn-ghost text-xs py-1 px-2.5"
              disabled={Boolean(busyAction)}
              onClick={() => onBulkApproveTop(3)}
            >
              <CheckCheck size={12} /> Approve top 3
            </button>
            <button
              type="button"
              className="btn btn-ghost text-xs py-1 px-2.5"
              disabled={Boolean(busyAction)}
              onClick={() => onBulkRejectBelow(65)}
            >
              <ThumbsDown size={12} /> Reject &lt; 65
            </button>
          </>
        )}

        <input ref={fileRef} type="file" accept=".csv,.json,application/json,text/csv" className="hidden" onChange={e => { void handleFile(e); }} />
        <button
          type="button"
          className="btn btn-ghost text-xs py-1 px-2.5"
          disabled={Boolean(busyAction)}
          onClick={() => fileRef.current?.click()}
        >
          <Upload size={12} /> Import metrics CSV/JSON
        </button>

        {!untrained && (
          <span className="ml-auto text-[11px] mono text-[var(--color-ink-mute)]">Keys: J/K select · A approve · R reject</span>
        )}
      </div>
    </div>
  );
}
