import { CheckCircle2, Link2, Upload } from 'lucide-react';
import { formatBytes } from '../../../lib/api';
import { Field } from '../../ui/Field';

const SOURCE_TYPES = [
  { key: 'file' as const, icon: Upload, label: 'Local video file', sub: 'MP4, MOV, MKV, WebM' },
  { key: 'url' as const, icon: Link2, label: 'Permitted VOD URL', sub: 'Finished VOD via yt-dlp' },
];

export function JobSourceForm({
  sourceType,
  onSourceTypeChange,
  file,
  onFileChange,
  url,
  onUrlChange,
  authorized,
  onAuthorizedChange,
  autoDeleteSource,
  onAutoDeleteSourceChange,
  title,
  onTitleChange,
}: {
  sourceType: 'file' | 'url';
  onSourceTypeChange: (v: 'file' | 'url') => void;
  file: File | null;
  onFileChange: (f: File | null) => void;
  url: string;
  onUrlChange: (v: string) => void;
  authorized: boolean;
  onAuthorizedChange: (v: boolean) => void;
  autoDeleteSource: boolean;
  onAutoDeleteSourceChange: (v: boolean) => void;
  title: string;
  onTitleChange: (v: string) => void;
}) {
  return (
    <>
      <Field label="Source input">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {SOURCE_TYPES.map(opt => {
            const active = sourceType === opt.key;
            const Icon = opt.icon;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => onSourceTypeChange(opt.key)}
                className={`p-3 rounded-lg border text-left transition-colors flex items-center gap-2 ${
                  active
                    ? 'bg-[#131d0f] border-[var(--color-accent)] text-[var(--color-ink)]'
                    : 'bg-[#0d1016] border-[#1f2430] text-[var(--color-ink-dim)]'
                }`}
              >
                <Icon size={15} className={active ? 'text-[var(--color-accent)]' : ''} />
                <div>
                  <div className="text-sm">{opt.label}</div>
                  <div className="text-[11px] text-[var(--color-ink-mute)]">{opt.sub}</div>
                </div>
              </button>
            );
          })}
        </div>
      </Field>

      {sourceType === 'file' ? (
        <Field label="Video file" hint="Processed locally; never leaves your PC">
          <label className="block border border-dashed border-[#2b3140] hover:border-[var(--color-accent)] rounded-xl p-5 text-center cursor-pointer bg-[#0d1016] transition-colors">
            <input
              type="file"
              accept="video/*,.mp4,.mov,.mkv,.webm"
              className="hidden"
              onChange={e => onFileChange(e.target.files?.[0] || null)}
            />
            {file ? (
              <div className="flex items-center justify-center gap-2 text-sm text-[var(--color-accent)] mono min-w-0">
                <CheckCircle2 size={16} className="shrink-0" />
                <span className="truncate">{file.name}</span>
                <span className="shrink-0">({formatBytes(file.size)})</span>
              </div>
            ) : (
              <div className="text-sm text-[var(--color-ink-dim)]">Click to choose a local test video or recording</div>
            )}
          </label>
        </Field>
      ) : (
        <div className="space-y-3">
          <Field label="VOD / Video URL" hint="YouTube VOD, Twitch VOD, direct MP4">
            <input className="inp" placeholder="https://..." value={url} onChange={e => onUrlChange(e.target.value)} />
          </Field>
          <label className="flex items-start gap-2.5 text-xs text-[var(--color-ink-dim)] cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5 accent-[var(--color-accent)]"
              checked={authorized}
              onChange={e => onAuthorizedChange(e.target.checked)}
            />
            <span>I own this video or have explicit permission to download and clip it.</span>
          </label>
          <label className="flex items-start gap-2.5 text-xs text-[var(--color-ink-mute)] cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5 accent-[var(--color-accent)]"
              checked={autoDeleteSource}
              onChange={e => onAutoDeleteSourceChange(e.target.checked)}
            />
            <span>Auto-delete downloaded source file after packaging (keeps transcript, signals, subtitles &amp; rendered MP4s).</span>
          </label>
        </div>
      )}

      <Field label="Working title" hint="Dashboard label">
        <input
          className="inp"
          placeholder="e.g. Product demo recording — take 1"
          value={title}
          onChange={e => onTitleChange(e.target.value)}
        />
      </Field>
    </>
  );
}
