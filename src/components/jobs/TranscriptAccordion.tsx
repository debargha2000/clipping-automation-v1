import { useState } from 'react';
import { Check, ChevronDown, ChevronUp, FileText, Pencil, X } from 'lucide-react';
import { isLowConfidenceWord, summarizeWordConfidence } from '../../lib/format';
import type { TranscriptSegment } from '../../lib/api';

function SegmentText({ seg }: { seg: TranscriptSegment }) {
  const words = (seg.words || []).filter(w => String(w.word || '').trim());
  const hasProbabilities = words.some(w => Number.isFinite(Number(w.probability)));
  if (words.length === 0 || !hasProbabilities) return <>{seg.text}</>;
  return (
    <>
      {words.map((word, idx) => {
        const low = isLowConfidenceWord(word);
        return (
          <span
            key={idx}
            className={low ? 'text-[var(--color-warn)] underline decoration-dotted underline-offset-2' : undefined}
            title={low ? `Low confidence: ${Math.round(Number(word.probability) * 100)}%` : undefined}
          >
            {word.word}
          </span>
        );
      })}
    </>
  );
}

export function TranscriptAccordion({
  transcript,
  canEdit = false,
  onEditSegment,
}: {
  transcript: TranscriptSegment[];
  canEdit?: boolean;
  onEditSegment?: (seg: TranscriptSegment, text: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  if (transcript.length === 0) return null;
  const confidence = summarizeWordConfidence(transcript);

  const startEdit = (seg: TranscriptSegment) => {
    setEditingId(seg.id);
    setDraft(seg.text);
  };
  const saveEdit = async (seg: TranscriptSegment) => {
    if (!onEditSegment || !draft.trim()) return;
    setSaving(true);
    try {
      const ok = await onEditSegment(seg, draft.trim());
      if (ok) setEditingId(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="card p-5">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center justify-between gap-3 text-left"
      >
        <div className="min-w-0 flex-1">
          <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)]">faster-whisper output</div>
          <h2 className="serif text-2xl mt-0.5 flex items-center gap-2 flex-wrap">
            <FileText size={18} className="text-[var(--color-accent-2)] shrink-0" /> Timestamped transcript ({transcript.length} segments)
          </h2>
          {confidence && (
            <div className="mono text-[11px] text-[var(--color-ink-dim)] mt-1">
              mean word confidence {Math.round(confidence.mean * 100)}% · {confidence.counted} scored word{confidence.counted === 1 ? '' : 's'}
              {confidence.lowCount > 0 && (
                <span className="text-[var(--color-warn)]"> · {confidence.lowCount} low-confidence word{confidence.lowCount === 1 ? '' : 's'} (marked amber — verify before publishing)</span>
              )}
            </div>
          )}
        </div>
        <span className="shrink-0">{open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}</span>
      </button>

      {open && (
        <div className="mt-4 max-h-[280px] overflow-auto divide-y divide-[var(--color-line)] border-t border-[var(--color-line)] pt-2">
          {transcript.map(seg => (
            <div key={seg.id} className="py-2 flex flex-col sm:flex-row sm:items-start gap-1.5 sm:gap-4 text-sm">
              <span className="mono text-xs text-[var(--color-accent-2)] shrink-0 sm:w-32 pt-0.5 flex flex-col gap-0.5">
                <span>{seg.start_sec.toFixed(1)}s – {seg.end_sec.toFixed(1)}s</span>
                {seg.speaker && <span className="text-[10px] text-[var(--color-accent)] uppercase tracking-wider">{seg.speaker}</span>}
              </span>
              {editingId === seg.id ? (
                <span className="flex-1 flex flex-wrap items-center gap-2 min-w-0">
                  <input
                    className="inp flex-1 min-w-[180px] text-sm"
                    value={draft}
                    autoFocus
                    disabled={saving}
                    onChange={e => setDraft(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') void saveEdit(seg);
                      if (e.key === 'Escape') setEditingId(null);
                    }}
                    aria-label="Edit transcript segment"
                  />
                  <button type="button" className="btn btn-primary text-xs py-1 px-2" disabled={saving || !draft.trim()} onClick={() => void saveEdit(seg)}>
                    <Check size={12} /> Save
                  </button>
                  <button type="button" className="btn btn-ghost text-xs py-1 px-2" disabled={saving} onClick={() => setEditingId(null)}>
                    <X size={12} /> Cancel
                  </button>
                </span>
              ) : (
                <>
                  <span className="text-[var(--color-ink-dim)] flex-1"><SegmentText seg={seg} /></span>
                  {canEdit && onEditSegment && (
                    <button
                      type="button"
                      className="btn btn-ghost text-xs py-0.5 px-1.5 shrink-0"
                      title="Correct this transcript segment"
                      aria-label={`Edit segment at ${seg.start_sec.toFixed(1)}s`}
                      onClick={() => startEdit(seg)}
                    >
                      <Pencil size={12} />
                    </button>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
