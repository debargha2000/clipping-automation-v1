import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, Loader2, Send, Share2 } from 'lucide-react';
import {
  errMsg,
  fetchSocialAccounts,
  planJobPublishRequest,
  queueJobPublishRequest,
  type Clip,
  type PlannedPublishTarget,
  type SocialAccount,
} from '../../lib/api';
import { StatusChip } from '../ui/Primitives';

export function PublishMatrixPanel({
  jobId,
  clips,
  onNotice,
  onError,
}: {
  jobId: string;
  clips: Clip[];
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [privacyLock, setPrivacyLock] = useState(true);
  const [allowPublicInstagram, setAllowPublicInstagram] = useState(false);
  const [matrix, setMatrix] = useState<Record<string, Record<string, boolean>>>({});
  const [preview, setPreview] = useState<{ planned: PlannedPublishTarget[]; skipped: Array<{ clip_id: string; account_id: string; reason: string }> } | null>(null);
  const [busy, setBusy] = useState<'plan' | 'queue' | null>(null);

  const renderedClips = useMemo(() => clips.filter(c => c.render_status === 'rendered'), [clips]);

  const loadAccounts = useCallback(async () => {
    try {
      const res = await fetchSocialAccounts();
      setAccounts(res.accounts.filter(a => a.status === 'active'));
      setPrivacyLock(res.privacyLock);
    } catch { /* accounts optional when unconfigured */ }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => { void loadAccounts(); }, 0);
    return () => clearTimeout(t);
  }, [loadAccounts]);

  if (renderedClips.length === 0) return null;

  function isChecked(clipId: string, accountId: string) {
    if (matrix[clipId] && accountId in matrix[clipId]) return matrix[clipId][accountId];
    return false;
  }

  function toggleCell(clipId: string, accountId: string) {
    setMatrix(prev => ({
      ...prev,
      [clipId]: { ...(prev[clipId] || {}), [accountId]: !isChecked(clipId, accountId) },
    }));
    setPreview(null);
  }

  function applyPreset(onlyApproved: boolean) {
    const next: Record<string, Record<string, boolean>> = {};
    for (const c of renderedClips) {
      next[c.id] = {};
      const keep = !onlyApproved || c.status === 'approved';
      for (const a of accounts) next[c.id][a.id] = keep;
    }
    setMatrix(next);
    setPreview(null);
  }

  async function runDryPlan() {
    setBusy('plan');
    try {
      const res = await planJobPublishRequest(jobId, {
        clip_ids: renderedClips.map(c => c.id),
        account_ids: accounts.map(a => a.id),
        matrix,
        allow_public: allowPublicInstagram,
      });
      setPreview({ planned: res.planned, skipped: res.skipped });
    } catch (e: unknown) {
      onError(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  async function submitQueue() {
    setBusy('queue');
    try {
      const res = await queueJobPublishRequest(jobId, {
        targets: preview?.planned || [],
        allow_public: allowPublicInstagram,
      });
      onNotice(`Queued ${res.count} publish target(s) safely (${privacyLock ? 'private/unlisted lock active' : 'custom privacy'}).`);
      setPreview(null);
    } catch (e: unknown) {
      onError(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--color-ink-mute)]">batch publishing fan-out</div>
          <h3 className="serif text-2xl mt-1 flex items-center gap-2">
            <Share2 size={18} className="text-[var(--color-accent)]" /> Schedule Multi-Account Uploads
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip tone={privacyLock ? 'cyan' : 'warn'}>{privacyLock ? 'Private/Unlisted lock ON' : 'Public enabled'}</StatusChip>
          <Link to="/social" className="btn btn-ghost text-xs">Manage accounts ({accounts.length})</Link>
        </div>
      </div>

      {accounts.length === 0 ? (
        <div className="text-xs mono text-[var(--color-ink-mute)]">
          Connect YouTube, Instagram, Facebook, or TikTok accounts on the <Link to="/social" className="text-[var(--color-accent)] underline">Social Accounts</Link> page to schedule batch uploads for these {renderedClips.length} rendered clips.
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-ghost text-xs" onClick={() => applyPreset(true)}>Approved clips only</button>
            <button type="button" className="btn btn-ghost text-xs" onClick={() => applyPreset(false)}>All rendered ({renderedClips.length})</button>
            <button type="button" className="btn btn-ghost text-xs" disabled={busy !== null} onClick={() => { void runDryPlan(); }}>
              {busy === 'plan' ? <Loader2 size={13} className="animate-spin" /> : <CalendarClock size={13} />} Dry-run preview
            </button>
            <button type="button" className="btn btn-primary text-xs ml-auto" disabled={busy !== null || !preview || preview.planned.length === 0} onClick={() => { void submitQueue(); }}>
              {busy === 'queue' ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
              Schedule batch{preview ? ` (${preview.planned.length})` : ''}
            </button>
          </div>

          {accounts.some(a => a.platform === 'instagram') && (
            <div className="text-xs border border-amber-700/50 rounded-lg p-3 space-y-2">
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={allowPublicInstagram}
                  disabled={privacyLock}
                  onChange={event => { setAllowPublicInstagram(event.target.checked); setPreview(null); }}
                />
                <span>I understand Instagram Reels may be public and explicitly authorize public Instagram posts in this batch.</span>
              </label>
              {privacyLock && <p className="text-amber-300">The privacy lock blocks Instagram publishing because this API cannot enforce a private audience. Disable the lock in configuration before opting into public Instagram posts.</p>}
            </div>
          )}

          <div className="overflow-x-auto max-h-60 border border-[var(--color-line)] rounded-lg">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#0d1016] border-b border-[var(--color-line)] mono text-[10px]">
                <tr>
                  <th className="p-2.5">Clip ({renderedClips.length})</th>
                  {accounts.map(a => (
                    <th key={a.id} className="p-2.5 text-center whitespace-nowrap">{a.platform} · {a.handle || a.display_name}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-line)]">
                {renderedClips.map(c => (
                  <tr key={c.id}>
                    <td className="p-2.5 max-w-[220px] truncate">{c.score} · {c.hook}</td>
                    {accounts.map(a => (
                      <td key={a.id} className="p-2.5 text-center">
                        <input type="checkbox" checked={isChecked(c.id, a.id)} onChange={() => toggleCell(c.id, a.id)} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {preview && (
            <div className="p-3 rounded-lg bg-[#0d1016] border border-[#1f2430] space-y-2 text-xs">
              <div className="mono text-[11px] text-[var(--color-accent)]">
                Dry-run plan: {preview.planned.length} post(s) ready, {preview.skipped.length} deferred/skipped.
              </div>
              <div className="max-h-40 overflow-y-auto space-y-1.5">
                {preview.planned.map(p => (
                  <div key={`${p.clip_id}:${p.account_id}`} className="flex flex-wrap gap-2 items-center mono text-[11px] text-[var(--color-ink-dim)]">
                    <span className="text-[var(--color-ink)]">[{p.platform} {p.account_handle}]</span>
                    <span>T{p.priority_tier} · {p.options.privacy}</span>
                    <span>{new Date(p.scheduled_at).toLocaleString()}</span>
                    <span className="truncate max-w-md text-[var(--color-ink-mute)]">"{p.rendered_title}"</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
