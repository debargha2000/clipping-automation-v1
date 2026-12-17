import { useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, KeyRound } from 'lucide-react';
import type { SocialPlatform } from '../../types/social';
import { StatusChip } from '../ui/Primitives';

const GUIDE_ITEMS: Array<{
  key: SocialPlatform;
  title: string;
  envVars: string[];
  note: string;
}> = [
  {
    key: 'youtube',
    title: 'YouTube Shorts (Google Cloud OAuth Web App)',
    envVars: ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'],
    note: 'Enable YouTube Data API v3, scopes youtube.upload + youtube.readonly, and add yourself as a Test User.',
  },
  {
    key: 'instagram',
    title: 'Instagram Reels (Meta App + Public S3/R2)',
    envVars: ['META_APP_ID', 'META_APP_SECRET', 'CLIPSMITH_S3_*'],
    note: 'Requires an Instagram Professional account linked to a Facebook Page + public HTTPS S3/R2 bucket.',
  },
  {
    key: 'facebook',
    title: 'Facebook Reels (Meta App)',
    envVars: ['META_APP_ID', 'META_APP_SECRET'],
    note: 'Uses Facebook Login (pages_show_list, pages_read_engagement, pages_manage_posts).',
  },
  {
    key: 'tiktok',
    title: 'TikTok Direct (Developer Portal)',
    envVars: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
    note: 'Requires Login Kit + Content Posting API (user.info.basic, video.publish). Default FILE_UPLOAD skips S3.',
  },
  {
    key: 'linkedin',
    title: 'LinkedIn Video (Developer Portal)',
    envVars: ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
    note: 'Requires Share on LinkedIn + OpenID Connect scopes (openid, profile, w_member_social).',
  },
  {
    key: 'threads',
    title: 'Meta Threads (Threads API + Public S3/R2)',
    envVars: ['THREADS_APP_ID', 'THREADS_APP_SECRET', 'CLIPSMITH_S3_*'],
    note: 'Requires threads_basic, threads_content_publish, threads_manage_insights + public HTTPS video_url.',
  },
  {
    key: 'bluesky',
    title: 'Bluesky ATProto (No OAuth App Required)',
    envVars: ['BLUESKY_PDS_BASE (optional)'],
    note: 'Connect directly using your Bluesky handle and an App Password from Settings -> Privacy & Security.',
  },
  {
    key: 'x',
    title: 'X (Twitter) OAuth 2.0 + Chunked Media',
    envVars: ['X_CLIENT_ID', 'X_CLIENT_SECRET'],
    note: 'Enable OAuth 2.0 PKCE with tweet.read, tweet.write, users.read, media.write, offline.access.',
  },
];

export function SocialSetupGuide({
  platforms,
  callbackUrls,
  socialEnabled,
}: {
  platforms: (Record<SocialPlatform, boolean> & { s3Configured: boolean }) | null;
  callbackUrls?: Record<SocialPlatform, string>;
  socialEnabled: boolean;
}) {
  const anyMissing = !platforms || !platforms.youtube || !platforms.instagram || !platforms.facebook || !platforms.tiktok || !socialEnabled;
  const [open, setOpen] = useState(anyMissing);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  function copyText(id: string, val: string) {
    navigator.clipboard?.writeText(val).then(() => {
      setCopiedKey(id);
      setTimeout(() => setCopiedKey(cur => (cur === id ? null : cur)), 1500);
    }).catch(() => {});
  }

  return (
    <section className="card p-5 space-y-4">
      <button type="button" className="w-full flex flex-wrap items-center justify-between gap-2 text-left" onClick={() => setOpen(v => !v)}>
        <div className="flex items-center gap-2">
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <KeyRound size={15} className="text-[var(--color-accent)]" />
          <span className="serif text-xl text-[var(--color-ink)]">OAuth &amp; .env Setup Checklist</span>
        </div>
        <div className="flex items-center gap-2">
          <StatusChip tone={socialEnabled ? 'accent' : 'warn'}>
            {socialEnabled ? 'Scheduler active' : 'Set CLIPSMITH_SOCIAL_ENABLED=1'}
          </StatusChip>
        </div>
      </button>

      {open && (
        <div className="space-y-3 pt-1">
          <div className="text-xs text-[var(--color-ink-dim)] leading-relaxed">
            Paste client credentials into <span className="mono text-[var(--color-ink)]">.env</span> at the repo root, register the exact Redirect URI below in each developer console, then restart <span className="mono text-[var(--color-ink)]">npm run dev</span> so Node loads the updated variables.
          </div>
          <div className="grid md:grid-cols-2 gap-3">
            {GUIDE_ITEMS.map(item => {
              const ready = Boolean(platforms?.[item.key]);
              const cb = callbackUrls?.[item.key] || `http://127.0.0.1:3001/api/social/accounts/${item.key}/callback`;
              return (
                <div key={item.key} className="border border-[var(--color-line)] rounded-lg p-3.5 bg-[#0d1016] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--color-ink)]">{item.title}</span>
                    <StatusChip tone={ready ? 'accent' : 'neutral'}>{ready ? 'configured' : 'setup env'}</StatusChip>
                  </div>
                  <div className="mono text-[11px] text-[var(--color-accent-2)] break-all">
                    {item.envVars.join(' · ')}
                  </div>
                  <div className="flex items-center gap-2 bg-[#080a0f] border border-[#1d222c] rounded px-2.5 py-1.5">
                    <span className="mono text-[10px] text-[var(--color-ink-dim)] truncate flex-1" title={cb}>{cb}</span>
                    <button type="button" className="text-[var(--color-ink-dim)] hover:text-[var(--color-ink)]" onClick={() => copyText(item.key, cb)} title="Copy callback URL">
                      {copiedKey === item.key ? <Check size={12} className="text-[var(--color-accent)]" /> : <Copy size={12} />}
                    </button>
                  </div>
                  <div className="text-[11px] text-[var(--color-ink-mute)] leading-snug">{item.note}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
