import crypto from 'node:crypto';
import { getConfig } from '../config.js';
import { createJobRecord } from '../db/repositories.js';
import { enqueueJob } from '../pipeline/queue.js';
import { logger } from './logger.js';
import { assertPublicSourceUrl } from './url-guard.js';

export function resolveChannelFeedSpec({ channelUrl = '', channelId = '', platform = 'youtube' } = {}) {
  const cleanUrl = String(channelUrl || '').trim();
  const plat = ['youtube', 'twitch', 'kick', 'rss'].includes(String(platform).toLowerCase())
    ? String(platform).toLowerCase()
    : 'youtube';
  let resolvedId = String(channelId || '').trim();
  let feedUrl = '';

  if (cleanUrl) {
    if (cleanUrl.endsWith('.xml') || cleanUrl.includes('/feeds/videos.xml')) {
      feedUrl = cleanUrl;
    }
    const chMatch = cleanUrl.match(/youtube\.com\/channel\/(UC[\w-]+)/i);
    if (chMatch) {
      resolvedId = chMatch[1];
      feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${chMatch[1]}`;
    } else if (!feedUrl && resolvedId && plat === 'youtube' && /^UC[\w-]+/.test(resolvedId)) {
      feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${resolvedId}`;
    } else if (!feedUrl) {
      feedUrl = cleanUrl;
    }
  } else if (resolvedId && plat === 'youtube') {
    feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${resolvedId}`;
  }
  if (!resolvedId) {
    resolvedId = crypto.createHash('sha1').update(feedUrl || cleanUrl).digest('hex').slice(0, 16);
  }
  return { platform: plat, channelId: resolvedId, feedUrl: feedUrl || cleanUrl };
}

function decodeXmlEntities(s) {
  return String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
}

export function parseChannelFeedXml(xmlText) {
  const entries = [];
  const raw = String(xmlText || '');
  const atomBlocks = [...raw.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)];
  for (const m of atomBlocks) {
    const block = m[1];
    const ytId = block.match(/<yt:videoId>([^<]+)<\/yt:videoId>/i)?.[1];
    const rawId = ytId || block.match(/<id>([^<]+)<\/id>/i)?.[1] || '';
    const link = block.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1] || (ytId ? `https://www.youtube.com/watch?v=${ytId}` : '');
    const title = decodeXmlEntities(block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || 'Watched Stream');
    if (link) entries.push({ videoId: rawId.trim() || link, url: decodeXmlEntities(link), title });
  }
  if (entries.length > 0) return entries;

  const rssItems = [...raw.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
  for (const m of rssItems) {
    const block = m[1];
    const link = decodeXmlEntities(block.match(/<link>([^<]+)<\/link>/i)?.[1] || '');
    const guid = decodeXmlEntities(block.match(/<guid[^>]*>([^<]+)<\/guid>/i)?.[1] || link);
    const title = decodeXmlEntities(block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || 'Watched Stream');
    if (link) entries.push({ videoId: guid || link, url: link, title });
  }
  return entries;
}

export function listWatchedChannels(db) {
  return db.prepare('SELECT * FROM watched_channels ORDER BY created_at DESC').all().map(r => ({
    ...r,
    active: Boolean(r.active),
    job_template: (() => { try { return JSON.parse(r.job_template_json || '{}'); } catch { return {}; } })(),
  }));
}

export function upsertWatchedChannel(db, input) {
  const spec = resolveChannelFeedSpec({ channelUrl: input.channel_url, channelId: input.channel_id, platform: input.platform });
  if (!spec.feedUrl) throw new Error('A valid channel_url or feed URL is required.');
  const now = new Date().toISOString();
  const id = input.id || crypto.randomUUID();
  const backlog = ['all', 'latest', 'none'].includes(input.backlog_mode) ? input.backlog_mode : getConfig().watch.backlog;
  const tplJson = JSON.stringify(input.job_template && typeof input.job_template === 'object' ? input.job_template : {});
  db.prepare(`
    INSERT INTO watched_channels (id, platform, channel_id, channel_name, channel_url, feed_url, job_template_json, backlog_mode, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(platform, channel_id) DO UPDATE SET
      channel_name = COALESCE(excluded.channel_name, channel_name),
      channel_url = COALESCE(excluded.channel_url, channel_url),
      feed_url = excluded.feed_url,
      job_template_json = excluded.job_template_json,
      backlog_mode = excluded.backlog_mode,
      active = excluded.active,
      updated_at = excluded.updated_at
  `).run(id, spec.platform, spec.channelId, String(input.channel_name || spec.channelId).slice(0, 120), input.channel_url || spec.feedUrl, spec.feedUrl, tplJson, backlog, input.active === false ? 0 : 1, now, now);
  return db.prepare('SELECT * FROM watched_channels WHERE platform = ? AND channel_id = ?').get(spec.platform, spec.channelId);
}

export function deleteWatchedChannel(db, id) {
  return db.prepare('DELETE FROM watched_channels WHERE id = ?').run(id).changes > 0;
}

export async function pollWatchedChannel(db, channel, { fetchFn = fetch, enqueueFn = enqueueJob } = {}) {
  const feedUrl = channel.feed_url || channel.channel_url;
  await assertPublicSourceUrl(feedUrl, { allowPrivate: getConfig().server.allowPrivateUrls });
  const res = await fetchFn(feedUrl, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Feed HTTP ${res.status} for ${channel.channel_name || channel.id}`);
  const entries = parseChannelFeedXml(await res.text());
  const now = new Date().toISOString();
  if (entries.length === 0) {
    db.prepare('UPDATE watched_channels SET last_polled_at = ?, updated_at = ? WHERE id = ?').run(now, now, channel.id);
    return { createdJobs: [], seen: 0 };
  }

  let candidates = [];
  if (!channel.last_video_id && channel.backlog_mode === 'none') {
    candidates = [];
  } else {
    const unseen = [];
    for (const e of entries) {
      if (channel.last_video_id && e.videoId === channel.last_video_id) break;
      unseen.push(e);
    }
    candidates = channel.backlog_mode === 'all' ? unseen.slice(0, 10).reverse() : unseen.slice(0, 1);
  }

  const tpl = (() => { try { return JSON.parse(channel.job_template_json || '{}'); } catch { return {}; } })();
  const createdJobs = [];
  for (const item of candidates) {
    const existing = db.prepare('SELECT id FROM jobs WHERE stream_url = ? LIMIT 1').get(item.url);
    if (existing) continue;
    const job = createJobRecord(db, {
      preset: 'gaming',
      reframe_mode: 'dynamic_crop',
      target_count: 6,
      ...tpl,
      source_type: 'url',
      stream_url: item.url,
      title: item.title,
      creator_key: `${channel.platform}:${channel.channel_id}`,
    });
    enqueueFn(job.id);
    createdJobs.push(job.id);
  }
  db.prepare('UPDATE watched_channels SET last_polled_at = ?, last_video_id = ?, updated_at = ? WHERE id = ?')
    .run(now, entries[0].videoId, now, channel.id);
  return { createdJobs, seen: entries.length, latestVideoId: entries[0].videoId };
}

export function attachWatchChannelScheduler(db, { fetchFn = fetch, enqueueFn = enqueueJob } = {}) {
  const intervalMs = getConfig().watch.intervalMs;
  if (!intervalMs || intervalMs <= 0) return () => {};
  const timer = setInterval(async () => {
    const channels = db.prepare('SELECT * FROM watched_channels WHERE active = 1').all();
    for (const ch of channels) {
      await pollWatchedChannel(db, ch, { fetchFn, enqueueFn }).catch(err => logger.warn('watch', `Channel poll failed for ${ch.id}`, { err }));
    }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
