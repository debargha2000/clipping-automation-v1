import { useCallback, useEffect, useState } from 'react';
import { Film, Palette, Plus, Search, Trash2 } from 'lucide-react';
import {
  createBrandKitRequest, deleteBrandKitRequest, errMsg,
  fetchBrandKits, searchBrollRequest,
  type BrandKit, type BrollAsset,
} from '../lib/api';
import { LoadingCard } from '../components/ui/Primitives';
import { ErrorBanner, NoticeBanner } from '../components/ui/StatusBanner';

export default function TeamLibrary() {
  const [kits, setKits] = useState<BrandKit[]>([]);
  const [assets, setAssets] = useState<BrollAsset[]>([]);
  const [q, setQ] = useState('');
  const [kitName, setKitName] = useState('');
  const [kitColor, setKitColor] = useState('#3DFFC6');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (query = '') => {
    try {
      const [kRes, bRes] = await Promise.all([
        fetchBrandKits().catch(() => ({ brand_kits: [] })),
        searchBrollRequest(query, true).catch(() => ({ assets: [] })),
      ]);
      setKits(kRes.brand_kits || []);
      setAssets(bRes.assets || []);
    } catch (e: unknown) {
      setErr(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => { void load(''); }, 0);
    return () => clearTimeout(t);
  }, [load]);

  if (loading) return <LoadingCard message="loading shared asset library…" />;

  return (
    <div className="space-y-6">
      <div>
        <div className="mono text-[10px] uppercase tracking-[0.25em] text-[var(--color-ink-mute)]">shared workspace assets · brand kits &amp; b-roll</div>
        <h1 className="serif text-4xl mt-2">Team Asset Library</h1>
      </div>
      {err && <ErrorBanner message={err} />}
      {notice && <NoticeBanner message={notice} />}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="panel p-5 space-y-4">
          <h2 className="text-sm font-medium text-white flex items-center gap-2"><Palette size={15} className="text-[var(--color-accent)]" /> Brand Kits ({kits.length})</h2>
          <div className="flex gap-2">
            <input className="input flex-1 text-xs" placeholder="Kit name" value={kitName} onChange={e => setKitName(e.target.value)} />
            <input type="color" className="h-9 w-11 rounded border border-[var(--color-line)] bg-transparent cursor-pointer" value={kitColor} onChange={e => setKitColor(e.target.value)} />
            <button type="button" disabled={busy || !kitName.trim()} className="btn btn-primary text-xs" onClick={() => {
              setBusy(true);
              void createBrandKitRequest({ name: kitName.trim(), primary_color: kitColor })
                .then(() => { setKitName(''); setNotice('Brand kit added.'); return load(q); })
                .catch(e => setErr(errMsg(e)))
                .finally(() => setBusy(false));
            }}>
              <Plus size={13} /> Add kit
            </button>
          </div>
          <ul className="space-y-2 text-xs">
            {kits.map(k => (
              <li key={k.id} className="flex items-center justify-between px-3 py-2 rounded bg-white/[0.02] border border-[var(--color-line)]">
                <span><span className="font-medium text-white">{k.name}</span> · <span className="text-zinc-500 font-mono">{k.font_name}</span></span>
                <button type="button" disabled={busy} className="text-rose-400" onClick={() => {
                  setBusy(true);
                  void deleteBrandKitRequest(k.id).then(() => load(q)).catch(e => setErr(errMsg(e))).finally(() => setBusy(false));
                }}><Trash2 size={13} /></button>
              </li>
            ))}
            {kits.length === 0 && <li className="text-zinc-500">No brand kits created yet.</li>}
          </ul>
        </section>

        <section className="panel p-5 space-y-4">
          <h2 className="text-sm font-medium text-white flex items-center gap-2"><Film size={15} className="text-[var(--color-accent)]" /> Semantic B-Roll Library ({assets.length})</h2>
          <div className="flex gap-2">
            <input className="input flex-1 text-xs" placeholder="Semantic query..." value={q} onChange={e => setQ(e.target.value)} />
            <button type="button" className="btn btn-ghost text-xs" onClick={() => { void load(q); }}><Search size={13} /> Search</button>
          </div>
          <ul className="space-y-2 text-xs">
            {assets.map(a => (
              <li key={a.id} className="px-3 py-2 rounded bg-white/[0.02] border border-[var(--color-line)] flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-white truncate">{a.title}</div>
                  <div className="text-zinc-500 font-mono text-[11px] truncate">{a.tags.join(', ') || a.local_path}</div>
                </div>
                <span className="text-zinc-400 font-mono shrink-0">{Math.round(a.duration_sec)}s</span>
              </li>
            ))}
            {assets.length === 0 && <li className="text-zinc-500">No B-roll clips registered yet.</li>}
          </ul>
        </section>
      </div>
    </div>
  );
}
