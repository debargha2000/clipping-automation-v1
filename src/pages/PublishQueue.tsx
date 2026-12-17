import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Eye, Pause, Play, RefreshCw, RotateCcw, TrendingUp, XCircle } from 'lucide-react';
import { PublishAttemptModal } from '../components/social/PublishAttemptModal';
import { PublishMobileList } from '../components/social/PublishMobileList';
import { LoadingCard, StatusChip } from '../components/ui/Primitives';
import { ErrorBanner, NoticeBanner } from '../components/ui/StatusBanner';
import { usePolling } from '../hooks/usePolling';
import {
  cancelPublishTargetRequest,
  errMsg,
  fetchPublishTargets,
  fetchSocialHealth,
  retryPublishTargetRequest,
  syncPublishMetricsRequest,
  toggleGlobalSocialPauseRequest,
  type PublishTarget,
  type SocialHealth,
} from '../lib/api';

const STATUS_TABS = ['all', 'scheduled', 'pending', 'uploading', 'published', 'failed', 'dead_letter', 'paused', 'cancelled'];

function statusTone(status: string): 'accent' | 'cyan' | 'warn' | 'danger' | 'neutral' {
  if (status === 'published') return 'accent';
  if (status === 'uploading' || status === 'processing_remote' || status === 'verifying') return 'cyan';
  if (status === 'dead_letter' || status === 'failed') return 'danger';
  if (status === 'paused' || status === 'scheduled') return 'warn';
  return 'neutral';
}

export default function PublishQueue() {
  const [targets, setTargets] = useState<PublishTarget[]>([]);
  const [health, setHealth] = useState<SocialHealth | null>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState<PublishTarget | null>(null);

  const load = useCallback(async () => {
    try {
      const [tRes, hRes] = await Promise.all([
        fetchPublishTargets({ status: statusFilter }),
        fetchSocialHealth(),
      ]);
      setTargets(tRes.targets);
      setHealth(hRes);
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    const t = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(t);
  }, [load]);

  const hasActive = targets.some(t => ['pending', 'scheduled', 'uploading', 'processing_remote', 'verifying'].includes(t.status));
  usePolling(load, hasActive, 2500);

  async function toggleGlobalPause() {
    if (!health) return;
    setBusy('global');
    try {
      const next = !health.globalPaused;
      await toggleGlobalSocialPauseRequest(next);
      setNotice(next ? 'Global fleet paused immediately.' : 'Global fleet resumed.');
      await load();
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  async function handleRetry(id: string) {
    setBusy(`retry:${id}`);
    try {
      await retryPublishTargetRequest(id);
      setNotice('Re-queued publish target (will check remote state before uploading).');
      await load();
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  async function handleCancel(id: string) {
    setBusy(`cancel:${id}`);
    try {
      await cancelPublishTargetRequest(id);
      await load();
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  async function handleSyncStats() {
    setBusy('sync');
    setErr(null);
    try {
      const res = await syncPublishMetricsRequest();
      setNotice(`Synced ${res.checked} published post(s): ${res.updated} updated, ${res.skipped} unchanged.`);
      await load();
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  if (loading) return <LoadingCard message="loading publish queue…" />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mono text-[10px] uppercase tracking-[0.25em] text-[var(--color-ink-mute)]">fleet scheduler · audit & retries</div>
          <h1 className="serif text-4xl mt-2">Publish Queue</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip tone={health?.enabled ? 'accent' : 'neutral'}>
            {health?.enabled ? 'Auto-scheduler ON' : 'CLIPSMITH_SOCIAL_ENABLED=0'}
          </StatusChip>
          <button
            className={health?.globalPaused ? 'btn btn-primary text-xs' : 'btn btn-danger text-xs'}
            disabled={busy === 'global'}
            onClick={() => { void toggleGlobalPause(); }}
          >
            {health?.globalPaused ? <Play size={14} /> : <Pause size={14} />}
            {health?.globalPaused ? 'Resume fleet' : 'Global pause'}
          </button>
          <button className="btn btn-ghost text-xs" disabled={busy === 'sync'} onClick={() => { void handleSyncStats(); }}>
            <TrendingUp size={13} /> {busy === 'sync' ? 'Syncing…' : 'Sync stats'}
          </button>
          <button className="btn btn-ghost text-xs" onClick={() => { void load(); }}><RefreshCw size={13} /> Refresh</button>
        </div>
      </div>

      {health && health.expiringTokens.length > 0 && (
        <ErrorBanner message={`Expiring OAuth token(s): ${health.expiringTokens.map(t => `${t.platform} ${t.handle} (${t.daysLeft}d)`).join(', ')}`} />
      )}
      {err && <ErrorBanner message={err} onDismiss={() => setErr(null)} />}
      {notice && <NoticeBanner message={notice} />}

      <div className="flex flex-wrap gap-1.5">
        {STATUS_TABS.map(st => (
          <button
            key={st}
            className={`px-3 py-1 rounded text-xs mono border transition-colors ${
              statusFilter === st
                ? 'bg-[#131d0f] border-[var(--color-accent)] text-[var(--color-ink)]'
                : 'bg-[#0d1016] border-[#1f2430] text-[var(--color-ink-mute)] hover:text-[var(--color-ink)]'
            }`}
            onClick={() => setStatusFilter(st)}
          >
            {st}
          </button>
        ))}
      </div>

      {targets.length === 0 ? (
        <div className="card p-8 text-sm text-[var(--color-ink-mute)] mono">
          No publish targets match "{statusFilter}". Plan a batch from any job page once accounts are connected.
        </div>
      ) : (
        <>
          <PublishMobileList targets={targets} busy={busy} statusTone={statusTone} onInspect={setInspecting} onRetry={id => void handleRetry(id)} onCancel={id => void handleCancel(id)} />
          <div className="hidden md:block card overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--color-line)] mono text-[10px] uppercase text-[var(--color-ink-mute)]">
              <tr>
                <th className="p-3">Clip / Tier</th>
                <th className="p-3">Account</th>
                <th className="p-3">Status</th>
                <th className="p-3">Schedule / Result</th>
                <th className="p-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-line)]">
              {targets.map(t => (
                <tr key={t.id} className="hover:bg-[#10141c]">
                  <td className="p-3 max-w-[240px]">
                    <div className="font-medium truncate">{t.clip_hook || t.rendered_title}</div>
                    <div className="mono text-[10px] text-[var(--color-ink-mute)]">T{t.priority_tier} · {String(t.options?.privacy || 'private')}</div>
                  </td>
                  <td className="p-3 mono">
                    <span>{t.platform}</span> · <span className="text-[var(--color-ink-dim)]">{t.account_handle || t.account_name}</span>
                  </td>
                  <td className="p-3">
                    <StatusChip tone={statusTone(t.status)}>{t.status} ({t.attempts}/{t.max_attempts})</StatusChip>
                  </td>
                  <td className="p-3 max-w-[280px] mono text-[11px]">
                    {t.permalink ? (
                      <a href={t.permalink} target="_blank" rel="noreferrer" className="text-[var(--color-accent)] hover:underline inline-flex items-center gap-1">
                        {t.remote_id || 'View post'} <ExternalLink size={11} />
                      </a>
                    ) : t.last_error ? (
                      <span className="text-[var(--color-danger)] block truncate" title={t.last_error}>{t.last_error}</span>
                    ) : (
                      <span className="text-[var(--color-ink-mute)]">{t.scheduled_at ? new Date(t.scheduled_at).toLocaleString() : 'immediate'}</span>
                    )}
                  </td>
                  <td className="p-3 text-right whitespace-nowrap space-x-1.5">
                    <button className="btn btn-ghost py-1 px-2 text-xs" onClick={() => setInspecting(t)}><Eye size={12} /> Inspect</button>
                    {['failed', 'dead_letter', 'paused'].includes(t.status) && (
                      <button className="btn btn-ghost py-1 px-2 text-xs" disabled={busy === `retry:${t.id}`} onClick={() => { void handleRetry(t.id); }}>
                        <RotateCcw size={12} /> Retry
                      </button>
                    )}
                    {!['published', 'cancelled'].includes(t.status) && (
                      <button className="btn btn-danger py-1 px-2 text-xs" disabled={busy === `cancel:${t.id}`} onClick={() => { void handleCancel(t.id); }}>
                        <XCircle size={12} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </>
      )}

      {inspecting && (
        <PublishAttemptModal target={inspecting} onClose={() => setInspecting(null)} onMetricsSaved={() => { setNotice('Saved publish metrics & updated Hermes memory weights.'); void load(); }} />
      )}
    </div>
  );
}
