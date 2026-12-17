import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Plus, Shield, Trash2, Users } from 'lucide-react';
import {
  createApiKeyRequest, createWorkspaceRequest, deleteApiKeyRequest, errMsg,
  fetchApiKeys, fetchWorkspacesList, type ApiKeyRow, type WorkspaceRow,
} from '../lib/api';
import { LoadingCard, StatusChip } from '../components/ui/Primitives';
import { ErrorBanner, NoticeBanner } from '../components/ui/StatusBanner';

const ROLES = [
  { role: 'owner', desc: 'Full workspace control, API keys, SSO & team management' },
  { role: 'editor', desc: 'Create/edit jobs, clips, templates & own social accounts' },
  { role: 'publisher', desc: 'Approve clips, manage publish queue & view analytics' },
  { role: 'viewer', desc: 'Read-only access to jobs, clips, metrics & diagnostics' },
];

export default function TeamSettings() {
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([]);
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [wsName, setWsName] = useState('');
  const [keyName, setKeyName] = useState('');
  const [keyRole, setKeyRole] = useState('editor');
  const [newToken, setNewToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [w, k] = await Promise.all([
        fetchWorkspacesList().catch(() => ({ workspaces: [] })),
        fetchApiKeys().catch(() => ({ keys: [] })),
      ]);
      setWorkspaces(w.workspaces || []);
      setKeys(k.keys || []);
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

  async function run(fn: () => Promise<void>) {
    setBusy(true); setErr(null); setNotice(null);
    try { await fn(); await load(); }
    catch (e: unknown) { setErr(errMsg(e)); }
    finally { setBusy(false); }
  }

  if (loading) return <LoadingCard message="loading team settings…" />;

  return (
    <div className="space-y-6">
      <div>
        <div className="mono text-[10px] uppercase tracking-[0.25em] text-[var(--color-ink-mute)]">enterprise workspaces · rbac &amp; api keys</div>
        <h1 className="serif text-4xl mt-2">Team &amp; Access Settings</h1>
      </div>
      {err && <ErrorBanner message={err} />}
      {notice && <NoticeBanner message={notice} />}
      {newToken && (
        <div className="panel p-4 border border-[var(--color-accent)]/40 text-xs space-y-1">
          <div className="text-[var(--color-accent)] font-medium">Copy your new API key now (shown once):</div>
          <code className="block font-mono text-white bg-black/50 px-3 py-2 rounded select-all">{newToken}</code>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="panel p-5 space-y-4">
          <h2 className="text-sm font-medium text-white flex items-center gap-2"><Users size={15} className="text-[var(--color-accent)]" /> Workspaces ({workspaces.length})</h2>
          <div className="flex gap-2">
            <input className="input flex-1 text-xs" placeholder="New workspace name" value={wsName} onChange={e => setWsName(e.target.value)} />
            <button type="button" disabled={busy || !wsName.trim()} className="btn btn-primary text-xs" onClick={() => run(async () => { await createWorkspaceRequest(wsName.trim()); setWsName(''); setNotice('Workspace created.'); })}>
              <Plus size={13} /> Create
            </button>
          </div>
          <ul className="space-y-2 text-xs">
            {workspaces.map(w => (
              <li key={w.id} className="flex items-center justify-between px-3 py-2 rounded bg-white/[0.02] border border-[var(--color-line)]">
                <span className="text-white font-medium">{w.name} <span className="text-zinc-500 font-mono">({w.slug})</span></span>
                <StatusChip tone="accent">{w.role}</StatusChip>
              </li>
            ))}
            {workspaces.length === 0 && <li className="text-zinc-500">Single-user mode active unless CLIPSMITH_MULTI_USER=1.</li>}
          </ul>
        </section>

        <section className="panel p-5 space-y-4">
          <h2 className="text-sm font-medium text-white flex items-center gap-2"><KeyRound size={15} className="text-[var(--color-accent)]" /> Scoped API Keys ({keys.length})</h2>
          <div className="flex flex-wrap gap-2">
            <input className="input flex-1 text-xs" placeholder="Key label (e.g. CI Runner)" value={keyName} onChange={e => setKeyName(e.target.value)} />
            <select className="input text-xs" value={keyRole} onChange={e => setKeyRole(e.target.value)}>
              {ROLES.map(r => <option key={r.role} value={r.role}>{r.role}</option>)}
            </select>
            <button type="button" disabled={busy || !keyName.trim()} className="btn btn-primary text-xs" onClick={() => run(async () => { const r = await createApiKeyRequest({ name: keyName.trim(), role: keyRole }); setNewToken(r.token); setKeyName(''); setNotice('API key issued.'); })}>
              <Plus size={13} /> Issue
            </button>
          </div>
          <ul className="space-y-2 text-xs">
            {keys.map(k => (
              <li key={k.id} className="flex items-center justify-between px-3 py-2 rounded bg-white/[0.02] border border-[var(--color-line)]">
                <span><code className="text-zinc-300 font-mono mr-2">{k.key_prefix}…</code>{k.name}</span>
                <div className="flex items-center gap-2">
                  <StatusChip tone="neutral">{k.role}</StatusChip>
                  <button type="button" disabled={busy} className="text-rose-400" onClick={() => run(async () => { await deleteApiKeyRequest(k.id); setNotice('API key revoked.'); })}><Trash2 size={13} /></button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className="panel p-5 space-y-2 text-xs">
        <h3 className="text-zinc-300 font-medium flex items-center gap-1.5"><Shield size={14} className="text-[var(--color-accent)]" /> RBAC Permission Matrix</h3>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 pt-1">
          {ROLES.map(r => (
            <div key={r.role} className="p-3 rounded bg-black/25 border border-[var(--color-line)]">
              <div className="font-mono text-white">{r.role}</div>
              <div className="text-zinc-400 mt-1">{r.desc}</div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
