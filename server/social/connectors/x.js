import fs from 'node:fs';
import { getConfig } from '../../config.js';
import { socialFetchJson } from '../http-client.js';

export const xConnector = {
  platform: 'x',

  async verifyRemote({ target, accessToken, fetcher = fetch }) {
    if (!target.remote_id) return { exists: false };
    const cfg = getConfig().social.x;
    const res = await socialFetchJson(`${cfg.apiBase}/2/tweets/${encodeURIComponent(target.remote_id)}?tweet.fields=public_metrics`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      fetcher,
    }).catch(() => null);
    if (res?.data?.id) {
      return { exists: true, published: true, remoteId: res.data.id, permalink: `https://x.com/i/web/status/${res.data.id}` };
    }
    return { exists: false };
  },

  async uploadAndPublish({ target, clipPath, accessToken, persistOptions, recordAttempt, isCancelled, fetcher = fetch }) {
    const cfg = getConfig().social.x;
    const bytes = fs.readFileSync(clipPath);

    const initAt = new Date().toISOString();
    const initRes = await socialFetchJson(`${cfg.uploadBase}/1.1/media/upload.json`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ command: 'INIT', total_bytes: String(bytes.length), media_type: 'video/mp4', media_category: 'tweet_video' }),
      fetcher,
    });
    const mediaId = initRes?.media_id_string;
    if (!mediaId) throw new Error('X media INIT did not return media_id_string');
    persistOptions({ media_id: mediaId });
    recordAttempt({ phase: 'init', started_at: initAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: mediaId });

    const upAt = new Date().toISOString();
    const chunkSize = 4 * 1024 * 1024;
    for (let seg = 0, offset = 0; offset < bytes.length; seg++, offset += chunkSize) {
      if (isCancelled?.()) throw new Error('Cancelled');
      const form = new FormData();
      form.append('command', 'APPEND');
      form.append('media_id', mediaId);
      form.append('segment_index', String(seg));
      form.append('media', new Blob([bytes.subarray(offset, offset + chunkSize)], { type: 'video/mp4' }), 'clip.mp4');
      await socialFetchJson(`${cfg.uploadBase}/1.1/media/upload.json`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
        body: form,
        fetcher,
      });
    }
    recordAttempt({ phase: 'media_upload', started_at: upAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: mediaId });

    const finRes = await socialFetchJson(`${cfg.uploadBase}/1.1/media/upload.json`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ command: 'FINALIZE', media_id: mediaId }),
      fetcher,
    });
    if (finRes?.processing_info?.state === 'failed') {
      throw new Error(finRes.processing_info?.error?.message || 'X video processing failed');
    }

    const pubAt = new Date().toISOString();
    const tweetRes = await socialFetchJson(`${cfg.apiBase}/2/tweets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: String(target.rendered_caption || target.rendered_title || '').slice(0, 280),
        media: { media_ids: [mediaId] },
      }),
      fetcher,
    });
    const tweetId = tweetRes?.data?.id;
    if (!tweetId) throw new Error('X tweet creation did not return data.id');
    recordAttempt({ phase: 'publish', started_at: pubAt, finished_at: new Date().toISOString(), http_status: 201, outcome: 'ok', container_id: tweetId });
    return {
      remoteId: tweetId,
      permalink: `https://x.com/i/web/status/${tweetId}`,
    };
  },

  async fetchMetrics({ target, accessToken, fetcher = fetch }) {
    const cfg = getConfig().social.x;
    const res = await socialFetchJson(`${cfg.apiBase}/2/tweets/${encodeURIComponent(target.remote_id)}?tweet.fields=public_metrics`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      fetcher,
    });
    const m = res?.data?.public_metrics || {};
    return {
      views: Number(m.impression_count ?? 0) || null,
      likes: Number(m.like_count ?? 0),
      comments: Number(m.reply_count ?? 0),
      shares: Number(m.retweet_count ?? 0),
    };
  },
};
