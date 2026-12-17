import { useCallback, useEffect, useState } from 'react';
import { Film, MessageSquare, Mic, Palette, Plus, Sparkles, Trash2, X } from 'lucide-react';
import { DubbingPanel } from './DubbingPanel';
import {
  addClipCommentRequest,
  addClipOverlayRequest,
  assignJobBrandKitRequest,
  autoSuggestOverlaysRequest,
  createBrandKitRequest,
  deleteBrandKitRequest,
  deleteClipOverlayRequest,
  deleteClipVoiceoverRequest,
  errMsg,
  fetchBrandKits,
  fetchClipComments,
  fetchClipOverlays,
  fetchClipVoiceover,
  generateClipVoiceoverRequest,
  searchBrollRequest,
  updateClipRequest,
  type BrandKit,
  type BrollAsset,
  type Clip,
  type ClipComment,
  type ClipOverlay,
  type ClipVoiceover,
  type Job,
  type SubtitleStyle,
} from '../../lib/api';

const CAPTION_STYLES: SubtitleStyle[] = ['karaoke', 'bold', 'clean', 'pop', 'glow', 'box', 'highlight', 'animated'];

type Props = { job: Job; clip: Clip; onClose: () => void; onSaved: () => void };

export function ClipStudioModal({ job, clip, onClose, onSaved }: Props) {
  const [tab, setTab] = useState<'style' | 'broll' | 'voiceover' | 'comments'>('style');
  const [style, setStyle] = useState<string>(clip.subtitle_style || '');
  const [kits, setKits] = useState<BrandKit[]>([]);
  const [kitId, setKitId] = useState<string>(job.brand_kit_id || '');
  const [newKitName, setNewKitName] = useState('');
  const [newKitColor, setNewKitColor] = useState('#3DFFC6');
  const [brollQ, setBrollQ] = useState(clip.tags.slice(0, 2).join(' '));
  const [assets, setAssets] = useState<BrollAsset[]>([]);
  const [overlays, setOverlays] = useState<ClipOverlay[]>([]);
  const [voiceover, setVoiceover] = useState<ClipVoiceover | null>(null);
  const [voScript, setVoScript] = useState(clip.excerpt || clip.hook || '');
  const [voLang, setVoLang] = useState('en');
  const [voLipsync, setVoLipsync] = useState(false);
  const [comments, setComments] = useState<ClipComment[]>([]);
  const [cmtBody, setCmtBody] = useState('');
  const [cmtTs, setCmtTs] = useState('0');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    const [kRes, oRes, vRes, cRes] = await Promise.all([
      fetchBrandKits().catch(() => ({ brand_kits: [] })),
      fetchClipOverlays(clip.id).catch(() => ({ overlays: [] })),
      fetchClipVoiceover(clip.id).catch(() => ({ voiceover: null })),
      fetchClipComments(clip.id).catch(() => ({ comments: [] })),
    ]);
    setKits(kRes.brand_kits || []);
    setOverlays(oRes.overlays || []);
    setVoiceover(vRes.voiceover || null);
    setComments(cRes.comments || []);
  }, [clip.id]);

  useEffect(() => {
    const t = setTimeout(() => { void loadAll(); }, 0);
    return () => clearTimeout(t);
  }, [loadAll]);

  async function run(task: () => Promise<void>) {
    setBusy(true); setErr(null); setStatus(null);
    try { await task(); await loadAll(); onSaved(); }
    catch (e: unknown) { setErr(errMsg(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="panel max-w-2xl w-full p-5 space-y-4 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 border-b border-[var(--color-line)] pb-3">
          <div>
            <h2 className="text-sm font-semibold text-white">Clip Studio · {clip.start_label}–{clip.end_label}</h2>
            <p className="text-xs text-zinc-400 line-clamp-1 mt-0.5">{clip.hook || clip.rationale}</p>
          </div>
          <button type="button" onClick={onClose} className="btn btn-ghost p-1.5" aria-label="Close Studio"><X size={15} /></button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {([
            ['style', 'Captions & Brand', Palette],
            ['broll', `B-Roll (${overlays.length})`, Film],
            ['voiceover', voiceover ? 'Voice-Over ✓' : 'Voice-Over', Mic],
            ['comments', `Comments (${comments.length})`, MessageSquare],
          ] as const).map(([key, label, Icon]) => (
            <button key={key} type="button" onClick={() => setTab(key)} className={`chip border cursor-pointer ${tab === key ? 'bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-accent)]' : 'border-[var(--color-line)] text-zinc-400'}`}>
              <Icon size={12} /> {label}
            </button>
          ))}
        </div>

        {status && <div className="text-xs px-3 py-2 rounded bg-[var(--color-accent)]/10 border border-[var(--color-accent)]/30 text-[var(--color-accent)]">{status}</div>}
        {err && <div className="text-xs px-3 py-2 rounded bg-rose-500/10 border border-rose-500/30 text-rose-300">{err}</div>}

        {tab === 'style' && (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex-1 min-w-[180px] space-y-1">
                <span className="text-zinc-400 block">Per-clip caption style</span>
                <select className="input w-full" value={style} onChange={e => setStyle(e.target.value)}>
                  <option value="">Inherit job default ({job.subtitle_style || 'karaoke'})</option>
                  {CAPTION_STYLES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              <button type="button" disabled={busy} className="btn btn-primary" onClick={() => run(async () => { await updateClipRequest(clip.id, { subtitle_style: style || null }); setStatus('Caption style saved (re-render to burn in).'); })}>Save style</button>
            </div>
            <div className="flex flex-wrap items-end gap-2 pt-2 border-t border-[var(--color-line)]">
              <label className="flex-1 min-w-[180px] space-y-1">
                <span className="text-zinc-400 block">Job Brand Kit</span>
                <select className="input w-full" value={kitId} onChange={e => setKitId(e.target.value)}>
                  <option value="">None (default styling)</option>
                  {kits.map(k => <option key={k.id} value={k.id}>{k.name} ({k.font_name})</option>)}
                </select>
              </label>
              <button type="button" disabled={busy} className="btn btn-primary" onClick={() => run(async () => { await assignJobBrandKitRequest(job.id, kitId || null); setStatus('Brand kit assigned to job.'); })}>Apply kit</button>
              {kitId && <button type="button" disabled={busy} className="btn btn-ghost text-rose-400" onClick={() => run(async () => { await deleteBrandKitRequest(kitId); setKitId(''); setStatus('Brand kit deleted.'); })}><Trash2 size={13} /></button>}
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <input className="input flex-1 min-w-[140px]" placeholder="New brand kit name" value={newKitName} onChange={e => setNewKitName(e.target.value)} />
              <input type="color" className="h-9 w-11 rounded border border-[var(--color-line)] bg-transparent cursor-pointer" value={newKitColor} onChange={e => setNewKitColor(e.target.value)} title="Accent color" />
              <button type="button" disabled={busy || !newKitName.trim()} className="btn btn-ghost" onClick={() => run(async () => { const k = await createBrandKitRequest({ name: newKitName.trim(), primary_color: newKitColor }); await assignJobBrandKitRequest(job.id, k.id); setKitId(k.id); setNewKitName(''); setStatus(`Created & applied "${k.name}".`); })}><Plus size={13} /> New kit</button>
            </div>
          </div>
        )}

        {tab === 'broll' && (
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap gap-2">
              <input className="input flex-1" placeholder="Semantic B-roll search..." value={brollQ} onChange={e => setBrollQ(e.target.value)} />
              <button type="button" disabled={busy} className="btn btn-ghost" onClick={() => run(async () => { const r = await searchBrollRequest(brollQ, true); setAssets(r.assets || []); setStatus(`Found ${r.assets?.length || 0} asset(s).`); })}>Search library</button>
              <button type="button" disabled={busy} className="btn btn-primary" onClick={() => run(async () => { const r = await autoSuggestOverlaysRequest(clip.id); setStatus(`Auto-placed ${r.overlays?.length || 0} overlay(s).`); })}><Sparkles size={13} /> Auto-suggest</button>
            </div>
            {assets.length > 0 && (
              <div className="space-y-1.5">
                {assets.slice(0, 5).map(a => (
                  <div key={a.id} className="flex items-center justify-between gap-2 px-3 py-1.5 rounded bg-white/[0.03] border border-[var(--color-line)]">
                    <span className="truncate text-zinc-200">{a.title} ({Math.round(a.duration_sec)}s)</span>
                    <button type="button" disabled={busy} className="btn btn-ghost py-1 px-2" onClick={() => run(async () => { await addClipOverlayRequest(clip.id, { asset_id: a.id, start_sec: 0, end_sec: Math.min(3, clip.duration_sec) }); setStatus(`Added overlay "${a.title}".`); })}><Plus size={12} /> Attach</button>
                  </div>
                ))}
              </div>
            )}
            <ul className="space-y-1.5">
              {overlays.map(o => (
                <li key={o.id} className="flex items-center justify-between px-3 py-1.5 rounded bg-black/30 border border-[var(--color-line)]">
                  <span>Overlay {o.mode} · {o.start_sec.toFixed(1)}s–{o.end_sec.toFixed(1)}s</span>
                  <button type="button" disabled={busy} className="text-rose-400 hover:underline" onClick={() => run(async () => { await deleteClipOverlayRequest(clip.id, o.id); setStatus('Overlay removed.'); })}>Remove</button>
                </li>
              ))}
              {overlays.length === 0 && <li className="text-zinc-500">No overlays attached to this clip yet.</li>}
            </ul>
          </div>
        )}

        {tab === 'voiceover' && (
          <div className="space-y-3 text-xs">
            <textarea rows={3} className="input w-full" placeholder="Narration script..." value={voScript} onChange={e => setVoScript(e.target.value)} />
            <div className="flex flex-wrap items-center gap-3">
              <input className="input w-24" placeholder="en" value={voLang} onChange={e => setVoLang(e.target.value)} title="Target language code" />
              <label className="flex items-center gap-1.5 text-zinc-300 cursor-pointer">
                <input type="checkbox" checked={voLipsync} onChange={e => setVoLipsync(e.target.checked)} /> Enable Wav2Lip dubbing (if WAV2LIP_DIR set)
              </label>
              <button type="button" disabled={busy} className="btn btn-primary ml-auto" onClick={() => run(async () => { const r = await generateClipVoiceoverRequest(clip.id, { script_text: voScript, language: voLang, lipsync: voLipsync }); setStatus(r.lipsync ? 'Voice-over + lip-sync generated.' : 'Voice-over generated (re-render to mix).'); })}>Generate voice-over</button>
              {voiceover && <button type="button" disabled={busy} className="btn btn-ghost text-rose-400" onClick={() => run(async () => { await deleteClipVoiceoverRequest(clip.id); setStatus('Voice-over removed.'); })}>Delete</button>}
            </div>
            {voiceover && <div className="text-zinc-400 font-mono text-[11px] truncate">Active track ({voiceover.language}): {voiceover.audio_path}</div>}
            <DubbingPanel
              clipId={clip.id}
              onDone={msg => { setStatus(msg); void loadAll(); onSaved(); }}
              onError={msg => setErr(msg)}
            />
          </div>
        )}

        {tab === 'comments' && (
          <div className="space-y-3 text-xs">
            <div className="flex gap-2">
              <input className="input w-20 font-mono" type="number" min={0} step={0.5} value={cmtTs} onChange={e => setCmtTs(e.target.value)} title="Offset (s)" />
              <input className="input flex-1" placeholder="Add review note..." value={cmtBody} onChange={e => setCmtBody(e.target.value)} />
              <button type="button" disabled={busy || !cmtBody.trim()} className="btn btn-primary" onClick={() => run(async () => { await addClipCommentRequest(clip.id, { body: cmtBody.trim(), timestamp_sec: Number(cmtTs) || 0 }); setCmtBody(''); setStatus('Comment saved.'); })}>Post</button>
            </div>
            <ul className="space-y-1.5 max-h-48 overflow-y-auto">
              {comments.map(c => (
                <li key={c.id} className="px-3 py-1.5 rounded bg-white/[0.02] border border-[var(--color-line)]">
                  <span className="text-[var(--color-accent)] font-mono mr-2">@{Number(c.timestamp_sec || 0).toFixed(1)}s</span>
                  <span className="text-zinc-400 mr-2">{c.author_name}:</span>
                  <span className="text-zinc-200">{c.body}</span>
                </li>
              ))}
              {comments.length === 0 && <li className="text-zinc-500">No comments on this clip yet.</li>}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
