import { useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { errMsg, updateAccountTemplateRequest, type SocialAccount } from '../../lib/api';
import { Field } from '../ui/Field';
import { ModalDialog } from '../ui/Primitives';
import { ErrorBanner } from '../ui/StatusBanner';

export function AccountTemplateModal({
  account,
  privacyLock,
  onClose,
  onSaved,
}: {
  account: SocialAccount;
  privacyLock: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const tpl = account.template;
  const [titleTpl, setTitleTpl] = useState(tpl?.title_template || '{hook}');
  const [captionTpl, setCaptionTpl] = useState(tpl?.caption_template || '{hook}\n\n{caption}\n\n{hashtags}\n{attribution}');
  const [hashtagsRaw, setHashtagsRaw] = useState((tpl?.hashtag_set || []).join(', '));
  const [attribution, setAttribution] = useState(tpl?.attribution_text || '');
  const [privacy, setPrivacy] = useState(tpl?.privacy || 'private');
  const [spacingMin, setSpacingMin] = useState(String(Math.round((tpl?.min_spacing_sec ?? 7200) / 60)));
  const [capOverride, setCapOverride] = useState(tpl?.daily_cap_override != null ? String(tpl.daily_cap_override) : '');
  const [shareToFeed, setShareToFeed] = useState(tpl?.share_to_feed ?? true);
  const [active, setActive] = useState(tpl?.active ?? true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const allowedPrivacies = account.capabilities?.privacies?.length
    ? account.capabilities.privacies
    : account.platform === 'youtube'
      ? ['private', 'unlisted', 'public']
      : account.platform === 'facebook'
        ? ['UNPUBLISHED', 'PUBLISHED']
        : account.platform === 'tiktok'
          ? ['SELF_ONLY', 'MUTUAL_FOLLOW_FRIENDS', 'PUBLIC_TO_EVERYONE']
          : account.platform === 'linkedin'
            ? ['CONNECTIONS', 'PUBLIC']
            : ['private', 'public'];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const hashtags = hashtagsRaw.split(',').map(s => s.trim()).filter(Boolean);
      const spacingSec = Math.max(60, Math.min(86400, (Number(spacingMin) || 120) * 60));
      const dailyCap = capOverride.trim() ? Number(capOverride.trim()) : null;
      await updateAccountTemplateRequest(account.id, {
        title_template: titleTpl,
        caption_template: captionTpl,
        hashtag_set: hashtags,
        attribution_text: attribution,
        privacy,
        share_to_feed: shareToFeed,
        min_spacing_sec: spacingSec,
        daily_cap_override: dailyCap,
        active,
        allow_public: !privacyLock,
      });
      onSaved();
      onClose();
    } catch (e2: unknown) {
      setErr(errMsg(e2));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalDialog maxWidth="max-w-lg" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--color-ink-mute)]">{account.platform} template</div>
            <h2 className="serif text-2xl truncate">{account.handle || account.display_name}</h2>
          </div>
          <button type="button" className="btn btn-ghost p-2 shrink-0" onClick={onClose}><X size={16} /></button>
        </div>
        {err && <ErrorBanner message={err} />}

        <Field label="Title template" hint="Supports {hook}, {preset}, {source_title}">
          <input className="inp text-sm" value={titleTpl} onChange={e => setTitleTpl(e.target.value)} />
        </Field>
        <Field label="Caption template" hint="Supports {hook}, {caption}, {cta}, {hashtags}, {attribution}">
          <textarea className="inp text-sm min-h-[100px]" value={captionTpl} onChange={e => setCaptionTpl(e.target.value)} />
        </Field>
        <Field label="Default hashtags" hint="Comma-separated; deterministically rotated per account">
          <input className="inp text-sm" value={hashtagsRaw} onChange={e => setHashtagsRaw(e.target.value)} placeholder="#shorts, #clips, #gaming" />
        </Field>
        <Field label="Source attribution / credit line">
          <input className="inp text-sm" value={attribution} onChange={e => setAttribution(e.target.value)} placeholder="Original stream by Creator" />
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Privacy">
            <select className="inp text-xs" value={privacy} onChange={e => setPrivacy(e.target.value)}>
              {allowedPrivacies.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </Field>
          <Field label="Min spacing (min)">
            <input className="inp text-xs" type="number" min={1} max={1440} value={spacingMin} onChange={e => setSpacingMin(e.target.value)} />
          </Field>
          <Field label="Daily cap override">
            <input className="inp text-xs" type="number" min={1} max={400} value={capOverride} onChange={e => setCapOverride(e.target.value)} placeholder="auto" />
          </Field>
        </div>
        {privacyLock && (
          <div className="mono text-[11px] text-[var(--color-warn)]">
            CLIPSMITH_SOCIAL_PRIVACY_LOCK=1 is active: public options are clamped to private/unlisted/SELF_ONLY when scheduling.
          </div>
        )}
        <div className="flex flex-wrap items-center gap-4 sm:gap-6 text-xs text-[var(--color-ink-dim)]">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /> Include in batch matrix
          </label>
          {account.platform === 'instagram' && (
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={shareToFeed} onChange={e => setShareToFeed(e.target.checked)} /> Share Reels to feed
            </label>
          )}
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy && <Loader2 size={14} className="animate-spin" />} Save template
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
