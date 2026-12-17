import { useCallback, useEffect, useState } from 'react';
import { Plus, Radio, RefreshCw, Trash2 } from 'lucide-react';
import {
  addWatchedChannelRequest,
  deleteWatchedChannelRequest,
  errMsg,
  fetchWatchedChannels,
  pollWatchedChannelRequest,
  toggleWatchedChannelRequest,
  type WatchedChannel,
} from '../lib/api';
import { LoadingCard, StatusChip } from '../components/ui/Primitives';
import { ErrorBanner, NoticeBanner } from '../components/ui/StatusBanner';

export default function WatchedChannels() {
  const [channels, setChannels] = useState<WatchedChannel[]>([]);
  const [loading, setLoading] = useState(true);
  const [platform, setPlatform] = useState('youtube');
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [backlog, setBacklog] = useState('latest');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetchWatchedChannels();
      setChannels(res.channels || []);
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

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key); setErr(null); setNotice(null);
    try { await fn(); await load(); }
    catch (e: unknown) { setErr(errMsg(e)); }
    finally { setBusy(null); }
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;
    await run('add', async () => {
      await addWatchedChannelRequest({ platform, channel_url: url.trim(), channel_name: name.trim() || undefined, backlog_mode: backlog });
      setUrl(''); setName('');
      setNotice('Watched channel saved. Scheduler polls automatically for new uploads.');
    });
  }

  if (loading) return <LoadingCard message="loading watched channels…" />;

  return (
    <div className="space-y-6">
      <div>
        <div className="mono text-[10px] uppercase tracking-[0.25em] text-[var(--color-ink-mute)]">rss automation · deduplicated ingest</div>
        <h1 className="serif text-4xl mt-2">Watched Channels</h1>
      </div>
      {err && <ErrorBanner message={err} />}
      {notice && <NoticeBanner message={notice} />}

      <form onSubmit={handleAdd} className="panel p-5 grid gap-3 sm:grid-cols-5 items-end">
        <label className="text-xs space-y-1">
          <span className="text-zinc-400 block">Platform</span>
          <select className="input w-full" value={platform} onChange={e => setPlatform(e.target.value)}>
            <option value="youtube">YouTube RSS</option>
            <option value="twitch">Twitch</option>
            <option value="kick">Kick</option>
            <option value="rss">Custom XML Feed</option>
          </select>
        </label>
        <label className="text-xs space-y-1 sm:col-span-2">
          <span className="text-zinc-400 block">Channel or Feed URL</span>
          <input className="input w-full" placeholder="https://www.youtube.com/channel/UC..." value={url} onChange={e => setUrl(e.target.value)} required />
        </label>
        <label className="text-xs space-y-1">
          <span className="text-zinc-400 block">Label &amp; Backlog</span>
          <div className="flex gap-1.5">
            <input className="input w-full" placeholder="Channel name" value={name} onChange={e => setName(e.target.value)} />
            <select className="input" value={backlog} onChange={e => setBacklog(e.target.value)}>
              <option value="latest">Latest</option>
              <option value="all">All new</option>
              <option value="none">Future only</option>
            </select>
          </div>
        </label>
        <button type="submit" disabled={Boolean(busy)} className="btn btn-primary h-10 justify-center">
          <Plus size={14} /> Watch channel
        </button>
      </form>

      <div className="panel p-5 space-y-3">
        <h2 className="text-sm font-medium text-white flex items-center gap-2"><Radio size={15} className="text-[var(--color-accent)]" /> Configured Feeds ({channels.length})</h2>
        {channels.length === 0 ? (
          <p className="text-xs text-zinc-500">No channels watched yet. Add a YouTube channel or XML feed URL above.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {channels.map(ch => (
              <li key={ch.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 rounded bg-white/[0.02] border border-[var(--color-line)]">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-white">{ch.channel_name || ch.channel_id}</span>
                    <StatusChip tone={ch.active ? 'accent' : 'warn'}>{ch.platform} · {ch.backlog_mode}</StatusChip>
                  </div>
                  <div className="text-zinc-500 font-mono text-[11px] truncate">{ch.feed_url}</div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button type="button" disabled={Boolean(busy)} className="btn btn-ghost text-xs py-1 px-2" onClick={() => run(`poll:${ch.id}`, async () => { const r = await pollWatchedChannelRequest(ch.id); setNotice(`Polled ${r.seen} item(s); queued ${r.createdJobs.length} job(s).`); })}>
                    <RefreshCw size={12} className={busy === `poll:${ch.id}` ? 'animate-spin' : ''} /> Poll now
                  </button>
                  <button type="button" disabled={Boolean(busy)} className="btn btn-ghost text-xs py-1 px-2" onClick={() => run(`tgl:${ch.id}`, async () => { await toggleWatchedChannelRequest(ch.id, !ch.active); })}>{ch.active ? 'Pause' : 'Resume'}</button>
                  <button type="button" disabled={Boolean(busy)} className="btn btn-ghost text-xs py-1 px-2 text-rose-400" onClick={() => run(`del:${ch.id}`, async () => { await deleteWatchedChannelRequest(ch.id); })}><Trash2 size={12} /></button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
