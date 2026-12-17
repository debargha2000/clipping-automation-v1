import { ExternalLink, Eye, RotateCcw, XCircle } from 'lucide-react';
import type { PublishTarget } from '../../types/social';
import { StatusChip } from '../ui/Primitives';

export function PublishMobileList({
  targets,
  busy,
  statusTone,
  onInspect,
  onRetry,
  onCancel,
}: {
  targets: PublishTarget[];
  busy: string | null;
  statusTone: (s: string) => 'accent' | 'cyan' | 'warn' | 'danger' | 'neutral';
  onInspect: (t: PublishTarget) => void;
  onRetry: (id: string) => void;
  onCancel: (id: string) => void;
}) {
  return (
    <div className="md:hidden space-y-3">
      {targets.map(t => (
        <div key={t.id} className="card p-4 space-y-2.5 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-medium truncate">{t.clip_hook || t.rendered_title}</div>
              <div className="mono text-[10px] text-[var(--color-ink-mute)]">
                {t.platform} · {t.account_handle || t.account_name} · T{t.priority_tier}
              </div>
            </div>
            <StatusChip tone={statusTone(t.status)}>{t.status} ({t.attempts}/{t.max_attempts})</StatusChip>
          </div>
          {t.permalink ? (
            <a href={t.permalink} target="_blank" rel="noreferrer" className="mono text-[11px] text-[var(--color-accent)] hover:underline inline-flex items-center gap-1">
              {t.remote_id || 'View post'} <ExternalLink size={11} />
            </a>
          ) : t.last_error ? (
            <div className="mono text-[11px] text-[var(--color-danger)] break-words">{t.last_error}</div>
          ) : (
            <div className="mono text-[11px] text-[var(--color-ink-mute)]">
              {t.scheduled_at ? new Date(t.scheduled_at).toLocaleString() : 'immediate'}
            </div>
          )}
          <div className="flex flex-wrap gap-2 pt-1 border-t border-[var(--color-line)]">
            <button className="btn btn-ghost py-1.5 px-2.5 text-xs flex-1" onClick={() => onInspect(t)}><Eye size={12} /> Inspect</button>
            {['failed', 'dead_letter', 'paused'].includes(t.status) && (
              <button className="btn btn-ghost py-1.5 px-2.5 text-xs" disabled={busy === `retry:${t.id}`} onClick={() => onRetry(t.id)}>
                <RotateCcw size={12} /> Retry
              </button>
            )}
            {!['published', 'cancelled'].includes(t.status) && (
              <button className="btn btn-danger py-1.5 px-2.5 text-xs" disabled={busy === `cancel:${t.id}`} onClick={() => onCancel(t.id)}>
                <XCircle size={12} />
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
