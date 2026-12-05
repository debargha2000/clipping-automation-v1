import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api, Clip, errMsg } from '../../lib/api';

function MetricInput({ label, v, on, ph }: { label: string; v: string; on: (s: string) => void; ph?: string }) {
  return (
    <div>
      <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mb-1">{label}</div>
      <input className="inp" value={v} onChange={e => on(e.target.value)} placeholder={ph} />
    </div>
  );
}

export function RejectModal({
  clip,
  onConfirm,
  onClose,
}: {
  clip: Clip;
  onConfirm: (reason: string) => Promise<void>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-md p-6" onClick={e => e.stopPropagation()}>
        <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)]">review feedback → hermes</div>
        <h3 className="serif text-2xl mt-1">Reject clip</h3>
        <p className="text-xs text-[var(--color-ink-dim)] mt-2">
          Hermes will lower weights for <span className="mono text-[var(--color-ink)]">{clip.tags.join(', ')}</span> and store your reason for future clip selection prompts.
        </p>
        <textarea
          className="inp mt-4 min-h-[80px]"
          placeholder="Optional reason (e.g. cut starts mid-sentence, weak hook)"
          value={reason}
          onChange={e => setReason(e.target.value)}
        />
        <div className="flex gap-2 mt-4">
          <button
            className="btn btn-danger"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await onConfirm(reason.trim());
              setBusy(false);
            }}
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : 'Reject & teach Hermes'}
          </button>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

export function FeedbackModal({ clip, onClose }: { clip: Clip; onClose: () => void }) {
  const [views, setViews] = useState('');
  const [retention, setRetention] = useState('');
  const [ctr, setCtr] = useState('');
  const [rating, setRating] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<null | number>(null);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const res = await api<{ ok: boolean; updates: number }>('/api/feedback', {
        method: 'POST',
        body: JSON.stringify({
          clip_id: clip.id,
          decision: 'metrics',
          views: views ? Number(views) : null,
          retention_pct: retention ? Number(retention) : null,
          ctr_pct: ctr ? Number(ctr) : null,
          viewer_rating: rating,
          notes: notes || null,
        }),
      });
      setDone(res.updates || 0);
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-lg p-6" onClick={e => e.stopPropagation()}>
        <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)]">feedback → hermes</div>
        <h3 className="serif text-2xl mt-1">Submit clip performance</h3>
        <p className="text-xs text-[var(--color-ink-dim)] mt-2">
          Enter ratings or post-publish Shorts metrics. Hermes updates weights for <span className="mono text-[var(--color-ink)]">{clip.tags.join(', ')}</span> and hook length.
        </p>

        {done == null ? (
          <div className="mt-5 grid grid-cols-2 gap-3">
            <MetricInput label="Views" v={views} on={setViews} ph="e.g. 18400" />
            <MetricInput label="Retention %" v={retention} on={setRetention} ph="e.g. 62" />
            <MetricInput label="CTR %" v={ctr} on={setCtr} ph="e.g. 7.2" />
            <div>
              <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mb-1">Rating</div>
              <div className="flex items-center gap-1">
                {[1, 2, 3, 4, 5].map(n => (
                  <button
                    key={n}
                    type="button"
                    className={`w-8 h-8 rounded-md border mono text-sm ${
                      rating != null && n <= rating
                        ? 'bg-[var(--color-accent)] text-black border-[var(--color-accent)]'
                        : 'bg-[#0d1016] border-[#1f2430] text-[var(--color-ink-dim)]'
                    }`}
                    onClick={() => setRating(rating === n ? null : n)}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <div className="col-span-2">
              <div className="mono text-[10px] uppercase tracking-widest text-[var(--color-ink-mute)] mb-1">Notes</div>
              <textarea
                className="inp min-h-[70px]"
                value={notes}
                onChange={e => setNotes(e.target.value)}
                placeholder="Optional — what worked, what didn’t"
              />
            </div>
            {err && <div className="col-span-2 text-xs text-[var(--color-danger)] mono">{err}</div>}
            <div className="col-span-2 flex items-center gap-2 pt-1">
              <button className="btn btn-primary" disabled={busy} onClick={submit}>
                {busy ? <><Loader2 size={14} className="animate-spin" /> updating…</> : 'Update Hermes weights'}
              </button>
              <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
            </div>
          </div>
        ) : (
          <div className="mt-6 text-sm text-[var(--color-ink-dim)]">
            <div className="text-[var(--color-accent)] mono mb-2">✓ Updated {done} heuristic weight{done === 1 ? '' : 's'}.</div>
            <div>Click “Re-score with Hermes” on the job or submit a new job to see the updated ranking.</div>
            <button className="btn btn-ghost mt-5" onClick={onClose}>Close</button>
          </div>
        )}
      </div>
    </div>
  );
}
