import crypto from 'node:crypto';

const CTA_BY_PRESET = {
  gaming: ['Drop your rank below.', 'Would you have clutched that?', 'Save this play for later.', 'Tag your duo.', 'Full breakdown in bio.'],
  irl: ['Real talk — what do you think?', 'Wait till the very end.', 'Send this to someone who needs it.', 'Best moment from the stream.', 'Drop your take below.'],
  podcast: ['Agree or disagree?', 'Save this clip for reference.', 'Tag someone who debates this.', 'Worth rewatching twice.', 'Comment your perspective.'],
  reaction: ['Look at that reaction.', 'Did you expect that twist?', 'Rate this moment 1–10.', 'Share with a friend.', 'Pause and look closely.'],
};

const PLATFORM_LIMITS = {
  youtube: { title: 100, caption: 5000, maxTags: 8, stripMarkdown: false },
  instagram: { title: 100, caption: 2200, maxTags: 8, stripMarkdown: true },
  facebook: { title: 100, caption: 2200, maxTags: 6, stripMarkdown: true },
  tiktok: { title: 150, caption: 2200, maxTags: 6, stripMarkdown: true },
  linkedin: { title: 100, caption: 3000, maxTags: 5, stripMarkdown: true },
  threads: { title: 100, caption: 500, maxTags: 3, stripMarkdown: true },
  bluesky: { title: 100, caption: 300, maxTags: 4, stripMarkdown: true },
  x: { title: 100, caption: 280, maxTags: 3, stripMarkdown: true },
};

function sliceUtf16Safe(str, maxLen) {
  const s = String(str || '');
  if (s.length <= maxLen) return s;
  let cut = s.slice(0, maxLen - 1);
  const lastCode = cut.charCodeAt(cut.length - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
}

function stripMarkdownFormatting(text) {
  return String(text || '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .trim();
}

export function normalizeCaptionForHash(text) {
  return String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function hashNormalizedText(text) {
  return crypto.createHash('sha256').update(normalizeCaptionForHash(text)).digest('hex');
}

export function computeClipRevisionHash(clip) {
  const payload = [
    String(clip?.status || 'pending'),
    String(clip?.hook || ''),
    String(clip?.caption || ''),
    Number(clip?.start_sec ?? 0).toFixed(2),
    Number(clip?.end_sec ?? 0).toFixed(2),
    clip?.framing_x == null ? 'auto' : Number(clip.framing_x).toFixed(3),
    String(clip?.subtitle_style || ''),
    String(clip?.render_checksum || ''),
  ].join('|');
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function isPrivacyPublic(platform, privacy) {
  const p = String(privacy || '').trim();
  if (platform === 'facebook') return p === 'PUBLISHED';
  if (platform === 'tiktok') return p === 'PUBLIC_TO_EVERYONE';
  if (platform === 'linkedin') return p === 'PUBLIC';
  return p === 'public';
}

export function resolveSafePrivacy({ platform, requestedPrivacy = null, capabilities = null, privacyLock = true, allowPublic = false }) {
  const fallback = platform === 'youtube' ? 'unlisted' : platform === 'tiktok' ? 'SELF_ONLY' : platform === 'facebook' ? 'UNPUBLISHED' : platform === 'linkedin' ? 'CONNECTIONS' : 'private';
  if (['instagram', 'threads', 'bluesky', 'x'].includes(platform)) {
    if (privacyLock || !allowPublic) {
      const label = platform === 'instagram' ? 'Instagram Reels' : `${platform} posts`;
      throw new Error(`${label} are public-only and require explicit public consent with the privacy lock disabled.`);
    }
    return 'public';
  }
  const candidate = String(requestedPrivacy || fallback).trim() || fallback;
  const allowed = Array.isArray(capabilities?.privacies) && capabilities.privacies.length > 0 ? capabilities.privacies : null;
  let resolved = allowed && !allowed.includes(candidate)
    ? (allowed.includes(fallback) ? fallback : allowed.find(value => !isPrivacyPublic(platform, value)))
    : candidate;
  if (!resolved) {
    if (allowed && !(allowPublic && !privacyLock)) {
      throw new Error(`${platform} has no non-public privacy option available.`);
    }
    resolved = allowed?.[0] || fallback;
  }
  if (isPrivacyPublic(platform, resolved) && (privacyLock || !allowPublic)) {
    if (allowed && !allowed.includes(fallback) && !allowed.some(value => !isPrivacyPublic(platform, value))) {
      throw new Error(`${platform} has no non-public privacy option available.`);
    }
    resolved = allowed?.includes(fallback) || !allowed ? fallback : allowed.find(value => !isPrivacyPublic(platform, value));
  }
  return resolved;
}

function buildHashtags({ clipTags, accountHashtags, platform, seedHex, maxTags, variantIdx }) {
  const rawPool = [
    ...(Array.isArray(accountHashtags) ? accountHashtags : []),
    ...(Array.isArray(clipTags) ? clipTags : []).map(t => `#${String(t).replace(/[^a-zA-Z0-9]/g, '')}`),
    ...(platform === 'youtube' ? ['#shorts'] : ['#reels', '#clips']),
  ];
  const unique = [];
  const seen = new Set();
  for (const raw of rawPool) {
    const clean = String(raw || '').trim().replace(/^#+/, '').replace(/[^a-zA-Z0-9_]/g, '');
    if (!clean) continue;
    const tag = `#${clean}`;
    const lower = tag.toLowerCase();
    if (!seen.has(lower)) { seen.add(lower); unique.push(tag); }
  }
  if (unique.length === 0) return '';
  const rot = (parseInt(seedHex.slice(0, 6), 16) + variantIdx) % unique.length;
  const rotated = [...unique.slice(rot), ...unique.slice(0, rot)];
  return rotated.slice(0, maxTags).join(' ');
}

export function renderAccountVariant({
  clip,
  job,
  account,
  template,
  existingHashes = new Set(),
}) {
  const limits = PLATFORM_LIMITS[account.platform] || PLATFORM_LIMITS.instagram;
  const presetCtas = CTA_BY_PRESET[job?.preset] || CTA_BY_PRESET.irl;
  const hook = String(clip.hook || 'Highlight clip').trim();
  const baseCaption = String(clip.caption || clip.rationale || '').trim();
  const tagsClean = (Array.isArray(clip.tags) ? clip.tags : []).map(t => String(t).trim()).filter(Boolean);

  for (let variantIdx = 0; variantIdx < 8; variantIdx++) {
    const seedHex = crypto.createHash('sha256').update(`${clip.id}:${account.id}:${variantIdx}`).digest('hex');
    const cta = presetCtas[(parseInt(seedHex.slice(6, 12), 16) + variantIdx) % presetCtas.length];
    const hashtags = buildHashtags({
      clipTags: tagsClean,
      accountHashtags: template?.hashtag_set || [],
      platform: account.platform,
      seedHex,
      maxTags: limits.maxTags,
      variantIdx,
    });
    const attr = template?.attribution_text ? String(template.attribution_text).trim() : '';
    const interpolate = tpl => String(tpl || '')
      .replace(/\{hook\}/g, hook)
      .replace(/\{caption\}/g, baseCaption)
      .replace(/\{cta\}/g, cta)
      .replace(/\{preset\}/g, job?.preset || '')
      .replace(/\{source_title\}/g, job?.title || '')
      .replace(/\{tags\}/g, tagsClean.join(', '))
      .replace(/\{hashtags\}/g, hashtags)
      .replace(/\{attribution\}/g, attr)
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    let title = interpolate(template?.title_template || '{hook}');
    let caption = interpolate(template?.caption_template || '{hook}\n\n{caption}\n\n{hashtags}\n{attribution}');
    if (!caption.includes(cta)) caption = `${caption}\n\n${cta}`.trim();
    if (variantIdx > 0) caption = `${caption} [${account.handle || account.display_name || account.platform}]`;

    if (limits.stripMarkdown) {
      title = stripMarkdownFormatting(title);
      caption = stripMarkdownFormatting(caption);
    }
    title = sliceUtf16Safe(title || hook, limits.title);
    caption = sliceUtf16Safe(caption, limits.caption);
    const captionHash = hashNormalizedText(caption);
    if (!existingHashes.has(captionHash) || variantIdx === 7) {
      existingHashes.add(captionHash);
      return { renderedTitle: title, renderedCaption: caption, captionHash, tags: tagsClean };
    }
  }
}
