import { CheckCircle2, Link2, Upload } from 'lucide-react';
import { Field } from '../../ui/Field';

export function JobSourceForm({
  sourceType,
  onSourceTypeChange,
  file,
  onFileChange,
  url,
  onUrlChange,
  authorized,
  onAuthorizedChange,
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
  title: string;
  onTitleChange: (v: string) => void;
}) {
  return (
    <>
      <Field label="Source input">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onSourceTypeChange('file')}
            className={`p-3 rounded-lg border text-left transition-colors flex items-center gap-2 ${
              sourceType === 'file'
                ? 'bg-[#131d0f] border-[var(--color-accent)] text-[var(--color-ink)]'
                : 'bg-[#0d1016] border-[#1f2430] text-[var(--color-ink-dim)]'
            }`}
          >
            <Upload size={15} className={sourceType === 'file' ? 'text-[var(--color-accent)]' : ''} />
            <div>
              <div className="text-sm">Local video file</div>
              <div className="text-[11px] text-[var(--color-ink-mute)]">MP4, MOV, MKV, WebM</div>
            </div>
          </button>
          <button
            type="button"
            onClick={() => onSourceTypeChange('url')}
            className={`p-3 rounded-lg border text-left transition-colors flex items-center gap-2 ${
              sourceType === 'url'
                ? 'bg-[#131d0f] border-[var(--color-accent)] text-[var(--color-ink)]'
                : 'bg-[#0d1016] border-[#1f2430] text-[var(--color-ink-dim)]'
            }`}
          >
            <Link2 size={15} className={sourceType === 'url' ? 'text-[var(--color-accent)]' : ''} />
            <div>
              <div className="text-sm">Permitted VOD URL</div>
              <div className="text-[11px] text-[var(--color-ink-mute)]">Finished VOD via yt-dlp</div>
            </div>
          </button>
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
              <div className="flex items-center justify-center gap-2 text-sm text-[var(--color-accent)] mono">
                <CheckCircle2 size={16} /> {file.name} ({(file.size / (1024 * 1024)).toFixed(2)} MB)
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
