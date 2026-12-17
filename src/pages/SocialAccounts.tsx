import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Link2, Loader2, Pause, Play, RefreshCw, SlidersHorizontal, Trash2 } from 'lucide-react';
import { AccountTemplateModal } from '../components/social/AccountTemplateModal';
import { SocialSetupGuide } from '../components/social/SocialSetupGuide';
import { LoadingCard, StatusChip } from '../components/ui/Primitives';
import { ErrorBanner, NoticeBanner } from '../components/ui/StatusBanner';
import {
  connectBlueskyRequest,
  connectSocialPlatformRequest,
  disconnectAccountRequest,
  errMsg,
  fetchSocialAccounts,
  toggleAccountPauseRequest,
  type SocialAccount,
  type SocialPlatform,
} from '../lib/api';

const PLATFORM_META: Array<{ key: SocialPlatform; label: string; capHint: string }> = [
  { key: 'youtube', label: 'YouTube Shorts', capHint: '100/day project bucket · 10k units' },
  { key: 'instagram', label: 'Instagram Reels', capHint: 'Keep < 40/24h rolling (requires S3/R2)' },
  { key: 'facebook', label: 'Facebook Reels', capHint: 'Pages only · Keep < 25/24h rolling' },
  { key: 'tiktok', label: 'TikTok Direct', capHint: 'Audited video.publish · < 12/creator/24h' },
  { key: 'linkedin', label: 'LinkedIn Video', capHint: 'REST Videos API · < 25/24h rolling' },
  { key: 'threads', label: 'Meta Threads', capHint: 'Reels Video Graph API · requires S3/R2' },
  { key: 'bluesky', label: 'Bluesky ATProto', capHint: 'Direct video blob · App Password login' },
  { key: 'x', label: 'X (Twitter) Video', capHint: 'Chunked media v2 · < 50/24h rolling' },
];

export default function SocialAccounts() {
  const [params] = useSearchParams();
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [platforms, setPlatforms] = useState<Record<SocialPlatform, boolean> & { s3Configured: boolean } | null>(null);
  const [callbackUrls, setCallbackUrls] = useState<Record<SocialPlatform, string> | undefined>(undefined);
  const [privacyLock, setPrivacyLock] = useState(true);
  const [socialEnabled, setSocialEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<SocialAccount | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetchSocialAccounts();
      setAccounts(res.accounts);
      setPlatforms(res.platforms);
      setPrivacyLock(res.privacyLock);
      setSocialEnabled(Boolean(res.socialEnabled));
      setCallbackUrls(res.callbackUrls);
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(t);
  }, [load]);

  const connectedParam = params.get('connected');
  const oauthErrParam = params.get('oauth_error');

  async function startConnect(platform: SocialPlatform) {
    if (accounts.some(a => a.platform === platform)) {
      if (!confirm(`A ${platform} account is already connected. Reconnecting may replace its stored OAuth tokens. Continue?`)) return;
    }
    if (platform === 'bluesky') {
      const handle = prompt('Bluesky handle or email (e.g. name.bsky.social):');
      const pass = handle ? prompt('Bluesky App Password:') : null;
      if (!handle || !pass) return;
      setBusy('connect:bluesky');
      setErr(null);
      try {
        const res = await connectBlueskyRequest(handle, pass);
        setNotice(`Connected Bluesky account ${res.account.handle}`);
        await load();
      } catch (e: unknown) { setErr(errMsg(e)); } finally { setBusy(null); }
      return;
    }
    setBusy(`connect:${platform}`);
    setErr(null);
    try {
      const { authUrl } = await connectSocialPlatformRequest(platform);
      window.location.assign(authUrl);
    } catch (e: unknown) {
      setErr(errMsg(e));
      setBusy(null);
    }
  }

  async function togglePause(acct: SocialAccount) {
    setBusy(`pause:${acct.id}`);
    try {
      await toggleAccountPauseRequest(acct.id, acct.status !== 'paused');
      await load();
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  async function disconnect(acct: SocialAccount) {
    if (!confirm(`Disconnect ${acct.handle || acct.display_name}? Stored encrypted tokens will be deleted.`)) return;
    setBusy(`del:${acct.id}`);
    try {
      await disconnectAccountRequest(acct.id);
      setNotice(`Disconnected ${acct.platform} account.`);
      await load();
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  if (loading) return <LoadingCard message="loading social accounts…" />;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mono text-[10px] uppercase tracking-[0.25em] text-[var(--color-ink-mute)]">social vault · rolling rate governance</div>
          <h1 className="serif text-4xl mt-2">Connected Accounts</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip tone={platforms?.s3Configured ? 'accent' : 'warn'}>
            {platforms?.s3Configured ? 'S3/R2 public staging ready' : 'S3/R2 staging not configured'}
          </StatusChip>
          <StatusChip tone={privacyLock ? 'cyan' : 'warn'}>
            {privacyLock ? 'Privacy safety lock ON' : 'Public posting unlocked'}
          </StatusChip>
          <button className="btn btn-ghost text-xs" onClick={() => { void load(); }}><RefreshCw size={13} /> Refresh</button>
        </div>
      </div>

      {connectedParam && <NoticeBanner message={`Connected ${connectedParam} (${params.get('count') || 1} account(s)). Tokens encrypted in vault.`} />}
      {oauthErrParam && <ErrorBanner message={`OAuth failed: ${oauthErrParam}`} />}
      {err && <ErrorBanner message={err} onDismiss={() => setErr(null)} />}
      {notice && <NoticeBanner message={notice} />}

      <section className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {PLATFORM_META.map(p => {
          const configured = Boolean(platforms?.[p.key]);
          return (
            <div key={p.key} className="card p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="serif text-xl">{p.label}</span>
                  <StatusChip tone={configured ? 'accent' : 'neutral'}>{configured ? 'ready' : 'setup env'}</StatusChip>
                </div>
                <div className="text-xs text-[var(--color-ink-mute)] mt-1">{p.capHint}</div>
              </div>
              <button
                className="btn btn-primary w-full justify-center text-xs"
                disabled={!configured || busy === `connect:${p.key}`}
                onClick={() => { void startConnect(p.key); }}
                title={configured ? 'Start OAuth connection' : 'Configure platform client credentials in .env first'}
              >
                {busy === `connect:${p.key}` ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />}
                Connect {p.key}
              </button>
            </div>
          );
        })}
      </section>

      <SocialSetupGuide platforms={platforms} callbackUrls={callbackUrls} socialEnabled={socialEnabled} />

      <section className="space-y-3">
        <h2 className="serif text-2xl">Fleet ({accounts.length})</h2>
        {accounts.length === 0 ? (
          <div className="card p-8 text-sm text-[var(--color-ink-mute)] mono">
            No social accounts connected yet. Configure client credentials in <span className="text-[var(--color-ink)]">.env</span> and connect a platform above.
          </div>
        ) : (
          <div className={accounts.length === 1 ? 'grid grid-cols-1 max-w-xl gap-4' : 'grid md:grid-cols-2 gap-4'}>
            {accounts.map(acct => {
              const q = acct.quota;
              const pct = q && q.dailyCap > 0 ? Math.min(100, Math.round((q.used / q.dailyCap) * 100)) : 0;
              return (
                <div key={acct.id} className="card p-5 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="mono text-[10px] uppercase tracking-wider px-2 py-0.5 rounded bg-[#141821] border border-[#232832]">{acct.platform}</span>
                        <span className="serif text-xl truncate">{acct.handle || acct.display_name}</span>
                      </div>
                      <div className="mono text-[11px] text-[var(--color-ink-mute)] mt-1 truncate">
                        id: {acct.external_id} · privacy: {acct.template?.privacy || 'private'}
                      </div>
                    </div>
                    <StatusChip tone={acct.status === 'active' ? 'accent' : acct.status === 'reauth_required' ? 'danger' : 'warn'}>
                      {acct.status}
                    </StatusChip>
                  </div>
                  {acct.last_error && <div className="text-xs text-[var(--color-danger)] mono truncate" title={acct.last_error}>{acct.last_error}</div>}
                  {q && (
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] mono text-[var(--color-ink-dim)]">
                        <span>{q.windowType === 'pt_midnight' ? 'PT day quota' : '24h rolling quota'}: {q.used}/{q.dailyCap}</span>
                        <span>queued: {q.queued}{q.unitCap != null ? ` · units: ${q.unitsUsed}/${q.unitCap}` : ''}</span>
                      </div>
                      <div className="h-1.5 rounded bg-[#151922] overflow-hidden">
                        <div className="h-full bg-[var(--color-accent)] transition-all" style={{ width: `${pct}%` }} />
                      </div>
                      {q.quotaSourceLabel && (
                        <div className="mono text-[10px] text-[var(--color-ink-mute)]">{q.quotaSourceLabel}</div>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button className="btn btn-ghost text-xs" onClick={() => setEditing(acct)}>
                      <SlidersHorizontal size={13} /> Template
                    </button>
                    <button className="btn btn-ghost text-xs" disabled={busy === `pause:${acct.id}`} onClick={() => { void togglePause(acct); }}>
                      {acct.status === 'paused' ? <Play size={13} /> : <Pause size={13} />}
                      {acct.status === 'paused' ? 'Resume' : 'Pause'}
                    </button>
                    <button className="btn btn-danger text-xs ml-auto" disabled={busy === `del:${acct.id}`} onClick={() => { void disconnect(acct); }}>
                      <Trash2 size={13} /> Disconnect
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {editing && (
        <AccountTemplateModal
          account={editing}
          privacyLock={privacyLock}
          onClose={() => setEditing(null)}
          onSaved={() => { void load(); setNotice(`Updated template for ${editing.handle || editing.display_name}.`); }}
        />
      )}
    </div>
  );
}
