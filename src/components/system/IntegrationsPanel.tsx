import { useCallback, useEffect, useState } from 'react';
import { Bell, Plug, Plus, RefreshCw, Send, Trash2, Webhook } from 'lucide-react';
import {
  createWebhookRequest,
  deleteWebhookRequest,
  errMsg,
  fetchDeadLetterDeliveries,
  fetchPlugins,
  fetchPushVapid,
  fetchWebhooks,
  reloadPluginsRequest,
  retryWebhookDeliveryRequest,
  subscribePushRequest,
  testPushRequest,
  testWebhookRequest,
  type DeadLetterDelivery,
  type PluginInfo,
  type WebhookRow,
} from '../../lib/api';

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

export function IntegrationsPanel() {
  const [webhooks, setWebhooks] = useState<WebhookRow[]>([]);
  const [deadLetters, setDeadLetters] = useState<DeadLetterDelivery[]>([]);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [eventsCsv, setEventsCsv] = useState('job:completed,clip:rendered');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [wh, dl, pl] = await Promise.all([
      fetchWebhooks().catch(() => null),
      fetchDeadLetterDeliveries().catch(() => null),
      fetchPlugins().catch(() => null),
    ]);
    if (Array.isArray(wh)) setWebhooks(wh);
    if (Array.isArray(dl?.deliveries)) setDeadLetters(dl.deliveries);
    if (pl?.plugins) setPlugins(pl.plugins);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(t);
  }, [load]);

  async function runAction(key: string, task: () => Promise<void>) {
    setBusy(key);
    setErr(null);
    setMsg(null);
    try {
      await task();
      await load();
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  async function addWebhook(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;
    await runAction('add-webhook', async () => {
      const events = eventsCsv.split(',').map(s => s.trim()).filter(Boolean);
      await createWebhookRequest({ name: name.trim() || 'Webhook', url: url.trim(), secret: secret.trim() || undefined, events });
      setName('');
      setUrl('');
      setSecret('');
      setMsg('Webhook endpoint added with HMAC-SHA256 signing.');
    });
  }

  async function enablePushAlerts() {
    await runAction('push-enable', async () => {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        throw new Error('Browser push notifications require a Service Worker + PushManager context.');
      }
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error('Notification permission denied.');
      const { publicKey } = await fetchPushVapid();
      const reg = await navigator.serviceWorker.ready;
      const keyBytes = urlBase64ToUint8Array(publicKey);
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes.buffer as ArrayBuffer,
      });
      const json = sub.toJSON();
      if (!json.endpoint || !json.keys) throw new Error('Push subscription failed to expose keys.');
      await subscribePushRequest({ endpoint: json.endpoint, keys: json.keys as Record<string, string> });
      setMsg('Browser push notifications enabled.');
    });
  }

  return (
    <section className="panel p-6 mb-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Webhook size={16} className="text-[var(--color-accent)]" />
          <h2 className="text-sm font-medium text-white">Automation, Plugins &amp; Push Alerts</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-ghost text-xs py-1 px-2.5" disabled={Boolean(busy)} onClick={enablePushAlerts}>
            <Bell size={13} /> Enable browser push
          </button>
          <button type="button" className="btn btn-ghost text-xs py-1 px-2.5" disabled={Boolean(busy)} onClick={() => runAction('push-test', async () => { const r = await testPushRequest(); setMsg(`Push test sent: ${r.sent ?? 0} delivered.`); })}>
            <Send size={13} /> Test push
          </button>
          <button type="button" className="btn btn-ghost text-xs py-1 px-2.5" disabled={Boolean(busy)} onClick={() => runAction('plugins', async () => { const r = await reloadPluginsRequest(); setMsg(`Reloaded ${r.loaded} plugin(s).`); })}>
            <RefreshCw size={13} className={busy === 'plugins' ? 'animate-spin' : ''} /> Reload plugins
          </button>
        </div>
      </div>

      {msg && <div className="text-xs px-3 py-2 rounded bg-[var(--color-accent)]/10 border border-[var(--color-accent)]/30 text-[var(--color-accent)]">{msg}</div>}
      {err && <div className="text-xs px-3 py-2 rounded bg-rose-500/10 border border-rose-500/30 text-rose-300">{err}</div>}

      <div className="grid gap-5 lg:grid-cols-2">
        <div className="space-y-3">
          <h3 className="text-xs uppercase tracking-wider text-zinc-400">Event Webhooks ({webhooks.length})</h3>
          <form onSubmit={addWebhook} className="grid gap-2 sm:grid-cols-2">
            <input className="input text-xs" placeholder="Label (e.g. Discord relay)" value={name} onChange={e => setName(e.target.value)} />
            <input className="input text-xs" placeholder="https://example.com/hook" value={url} onChange={e => setUrl(e.target.value)} required />
            <input className="input text-xs" placeholder="Signing secret (optional)" value={secret} onChange={e => setSecret(e.target.value)} />
            <div className="flex gap-2">
              <input className="input text-xs flex-1" placeholder="Events CSV" value={eventsCsv} onChange={e => setEventsCsv(e.target.value)} />
              <button type="submit" className="btn btn-primary text-xs px-3" disabled={Boolean(busy)}>
                <Plus size={13} /> Add
              </button>
            </div>
          </form>
          {webhooks.length === 0 ? (
            <p className="text-xs text-zinc-500">No webhooks configured yet. Add an HTTPS endpoint to stream job and publish events.</p>
          ) : (
            <ul className="space-y-2 text-xs">
              {webhooks.map(w => (
                <li key={w.id} className="flex items-center justify-between gap-2 px-3 py-2 rounded bg-white/[0.02] border border-[var(--color-line)]">
                  <div className="min-w-0">
                    <div className="text-zinc-200 font-medium truncate">{w.name}</div>
                    <div className="text-zinc-500 font-mono text-[11px] truncate">{w.url}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button type="button" className="btn btn-ghost text-[11px] py-1 px-2" disabled={Boolean(busy)} onClick={() => runAction(`wh-test:${w.id}`, async () => { const r = await testWebhookRequest(w.id); setMsg(`Webhook test status: ${r.status}`); })}>Test</button>
                    <button type="button" className="btn btn-ghost text-[11px] py-1 px-2 text-rose-400" disabled={Boolean(busy)} onClick={() => runAction(`wh-del:${w.id}`, async () => { await deleteWebhookRequest(w.id); setMsg('Webhook deleted.'); })} title="Delete webhook"><Trash2 size={12} /></button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {deadLetters.length > 0 && (
            <div className="pt-2 space-y-1.5 text-xs">
              <div className="text-[11px] uppercase tracking-wider text-amber-400">Dead-letter deliveries ({deadLetters.length})</div>
              {deadLetters.slice(0, 5).map(d => (
                <div key={d.id} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-amber-500/10 border border-amber-500/20">
                  <div className="min-w-0 truncate text-amber-200">{d.webhook_name}: {d.event_type} · {d.error || 'failed'}</div>
                  <button type="button" disabled={Boolean(busy)} className="btn btn-ghost text-[11px] py-0.5 px-2 shrink-0" onClick={() => runAction(`dl:${d.id}`, async () => { const r = await retryWebhookDeliveryRequest(d.id); setMsg(`Retry outcome: ${r.status}`); })}>Retry</button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-3">
          <h3 className="text-xs uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
            <Plug size={12} /> Loaded Plugins ({plugins.length})
          </h3>
          {plugins.length === 0 ? (
            <p className="text-xs text-zinc-500">No local plugins active. Drop modules + <code className="font-mono text-zinc-400">plugin.json</code> manifests into <code className="font-mono text-zinc-400">CLIPSMITH_PLUGIN_DIR</code>.</p>
          ) : (
            <ul className="space-y-2 text-xs">
              {plugins.map(p => (
                <li key={p.name} className="px-3 py-2 rounded bg-white/[0.02] border border-[var(--color-line)] flex items-center justify-between gap-2">
                  <div>
                    <div className="text-zinc-200 font-medium">{p.name} {p.version && <span className="text-zinc-500 font-mono text-[11px]">v{p.version}</span>}</div>
                    {p.error ? (
                      <div className="text-rose-400 text-[11px]">{p.error}</div>
                    ) : (
                      <div className="text-zinc-500 text-[11px]">{p.capabilities?.join(', ') || 'hooks active'}</div>
                    )}
                  </div>
                  <span className="chip border border-[var(--color-line)] text-zinc-400 text-[10px]">{p.runtime || 'node'}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
