import { useState } from 'react';
import { Languages } from 'lucide-react';
import { dubClipRequest, errMsg } from '../../lib/api';

const LANGS = ['es', 'pt', 'hi', 'id', 'fr', 'de', 'ja', 'ko', 'zh', 'ar', 'ru', 'it', 'tr', 'vi', 'th', 'pl', 'nl', 'sv', 'en'];

export function DubbingPanel({ clipId, onDone, onError }: { clipId: string; onDone: (msg: string) => void; onError: (msg: string) => void }) {
  const [lang, setLang] = useState('es');
  const [dualAudio, setDualAudio] = useState(true);
  const [busy, setBusy] = useState(false);

  async function runDub() {
    setBusy(true);
    try {
      const res = await dubClipRequest(clipId, { target_language: lang, dual_audio: dualAudio });
      onDone(`Dubbed ${res.translatedSegments} segment(s) into "${res.language}".`);
    } catch (e: unknown) {
      onError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pt-3 border-t border-[var(--color-line)] space-y-2 text-xs">
      <div className="flex items-center gap-1.5 text-zinc-300 font-medium">
        <Languages size={13} className="text-[var(--color-accent)]" /> Multilingual AI Dubbing (19 languages)
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select className="input w-24" value={lang} onChange={e => setLang(e.target.value)}>
          {LANGS.map(l => <option key={l} value={l}>{l.toUpperCase()}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-zinc-400 cursor-pointer">
          <input type="checkbox" checked={dualAudio} onChange={e => setDualAudio(e.target.checked)} /> Dual-audio track + bilingual SRT
        </label>
        <button type="button" disabled={busy} className="btn btn-ghost ml-auto" onClick={() => { void runDub(); }}>
          {busy ? 'Dubbing…' : 'Dub clip'}
        </button>
      </div>
    </div>
  );
}
