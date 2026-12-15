import { useEffect, useState } from 'react';
import { Loader2, TrendingUp, X } from 'lucide-react';
import {
  errMsg,
  fetchPublishTargetDetail,
  submitPublishMetricsRequest,
  type PublishAttempt,
  type PublishTarget,
} from '../../lib/api';
import { Field } from '../ui/Field';
import { StatusChip } from '../ui/Primitives';
import { ErrorBanner } from '../ui/StatusBanner';

export function PublishAttemptModal({
  target,
  onClose,
  onMetricsSaved,
}: {
  target: PublishTarget;
  onClose: () => void;
  onMetricsSaved: () => void;
}) {
  const [attempts, setAttempts] = useState<PublishAttempt[]>([]);
  const [views, setViews] = useState('');
  const [retention, setRetention] = useState('');
  const [ctr, setCtr] = useState('');
  const [rating, setRating] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      fetchPublishTargetDetail(target.id)
        .then(res => setAttempts(res.attempts || []))
        .catch(e => setErr(errMsg(e)));
    }, 0);
    return () => clearTimeout(t);
  }, [target.id]);

  async function saveMetrics(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await submitPublishMetricsRequest({
        target_id: target.id,
        views: views ? Number(views) : null,
        retention_pct: retention ? Number(retention) : null,
        ctr_pct: ctr ? Number(ctr) : null,
        viewer_rating: rating ? Number(rating) : null,
      });
      onMetricsSaved();
      onClose();
    } catch (e2: unknown) {
      setErr(errMsg(e2));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="card max-w-2xl w-full p-6 space-y-5 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--color-ink-mute)]">
              {target.platform} · {target.account_handle}
            </div>
            <h2 className="serif text-2xl mt-1">{target.clip_hook || target.rendered_title}</h2>
          </div>
          <button className="btn btn-ghost p-2" onClick={onClose}><X size={16} /></button>
        </div>

        {err && <ErrorBanner message={err} />}

        <div className="p-3 rounded-lg bg-[#0d1016] border border-[#1f2430] text-xs space-y-1">
          <div className="mono text-[10px] uppercase text-[var(--color-ink-mute)]">Rendered caption</div>
          <div className="whitespace-pre-wrap text-[var(--color-ink-dim)]">{target.rendered_caption}</div>
        </div>

        <div className="space-y-2">
          <div className="mono text-xs text-[var(--color-ink-dim)]">Attempt Audit Trail ({attempts.length})</div>
          {attempts.length === 0 ? (
            <div className="text-xs text-[var(--color-ink-mute)] mono">No upload attempts recorded yet.</div>
          ) : (
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {attempts.map(a => (
                <div key={a.id} className="p-2.5 rounded bg-[#0d1016] border border-[#1f2430] flex flex-wrap items-center gap-2 text-xs mono">
                  <StatusChip tone={a.outcome === 'ok' || a.outcome === 'deduped' ? 'accent' : a.outcome === 'rate_limited' ? 'warn' : 'danger'}>
                    #{a.attempt_num} {a.phase} · {a.outcome}
                  </StatusChip>
                  {a.http_status && <span className="text-[var(--color-ink-mute)]">HTTP {a.http_status}</span>}
                  {a.quota_units > 0 && <span className="text-[var(--color-ink-mute)]">+{a.quota_units}u</span>}
                  {a.provider_message && <span className="text-[var(--color-ink-dim)] truncate flex-1">{a.provider_message}</span>}
                </div>
              ))}
            </div>
          )}
        </div>

        <form onSubmit={saveMetrics} className="space-y-3 border-t border-[var(--color-line)] pt-4">
          <div className="flex items-center gap-2 text-sm font-medium">
            <TrendingUp size={15} className="text-[var(--color-accent)]" /> Record Performance & Train Hermes Memory
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Field label="Views"><input className="inp text-xs" type="number" min={0} value={views} onChange={e => setViews(e.target.value)} /></Field>
            <Field label="Retention %"><input className="inp text-xs" type="number" min={0} max={100} step="0.1" value={retention} onChange={e => setRetention(e.target.value)} /></Field>
            <Field label="CTR %"><input className="inp text-xs" type="number" min={0} max={100} step="0.1" value={ctr} onChange={e => setCtr(e.target.value)} /></Field>
            <Field label="Rating (1-5)"><input className="inp text-xs" type="number" min={1} max={5} value={rating} onChange={e => setRating(e.target.value)} /></Field>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost text-xs" onClick={onClose}>Close</button>
            <button type="submit" className="btn btn-primary text-xs" disabled={busy}>
              {busy && <Loader2 size={13} className="animate-spin" />} Save metrics
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
