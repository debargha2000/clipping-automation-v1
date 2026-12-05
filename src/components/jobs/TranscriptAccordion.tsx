import { useState } from 'react';
import { ChevronDown, ChevronUp, FileText } from 'lucide-react';
import type { TranscriptSegment } from '../../lib/api';

export function TranscriptAccordion({ transcript }: { transcript: TranscriptSegment[] }) {
  const [open, setOpen] = useState(false);
  if (transcript.length === 0) return null;

  return (
    <section className="card p-5">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center justify-between text-left"
      >
        <div>
          <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)]">faster-whisper output</div>
          <h2 className="serif text-2xl mt-0.5 flex items-center gap-2">
            <FileText size={18} className="text-[var(--color-accent-2)]" /> Timestamped transcript ({transcript.length} segments)
          </h2>
        </div>
        {open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
      </button>

      {open && (
        <div className="mt-4 max-h-[280px] overflow-auto divide-y divide-[var(--color-line)] border-t border-[var(--color-line)] pt-2">
          {transcript.map(seg => (
            <div key={seg.id} className="py-2 flex gap-4 text-sm">
              <span className="mono text-xs text-[var(--color-accent-2)] shrink-0 w-28">
                {seg.start_sec.toFixed(1)}s – {seg.end_sec.toFixed(1)}s
              </span>
              <span className="text-[var(--color-ink-dim)]">{seg.text}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
