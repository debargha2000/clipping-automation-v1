import fs from 'node:fs';
import { getConfig } from '../../config.js';
import { socialFetchJson } from '../http-client.js';

export const blueskyConnector = {
  platform: 'bluesky',

  async verifyRemote({ target, accessToken, fetcher = fetch }) {
    if (!target.remote_id) return { exists: false };
    const cfg = getConfig().social.bluesky;
    const res = await socialFetchJson(`${cfg.pdsBase}/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(target.remote_id)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      fetcher,
    }).catch(() => null);
    if (res?.thread?.post?.uri) {
      return { exists: true, published: true, remoteId: res.thread.post.uri, permalink: target.permalink };
    }
    return { exists: false };
  },

  async uploadAndPublish({ target, clipPath, account, accessToken, persistOptions, recordAttempt, fetcher = fetch }) {
    const cfg = getConfig().social.bluesky;
    const upAt = new Date().toISOString();
    const blobRes = await socialFetchJson(`${cfg.pdsBase}/xrpc/com.atproto.repo.uploadBlob`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'video/mp4' },
      body: fs.readFileSync(clipPath),
      fetcher,
    });
    const blob = blobRes?.blob;
    if (!blob) throw new Error('Bluesky uploadBlob failed to return blob reference');
    recordAttempt({ phase: 'media_upload', started_at: upAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: blob?.ref?.$link || null });
    persistOptions({ blob_cid: blob?.ref?.$link || null });

    const pubAt = new Date().toISOString();
    const postRes = await socialFetchJson(`${cfg.pdsBase}/xrpc/com.atproto.repo.createRecord`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo: account.external_id,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: String(target.rendered_caption || target.rendered_title || '').slice(0, 300),
          createdAt: pubAt,
          embed: {
            $type: 'app.bsky.embed.video',
            video: blob,
            aspectRatio: { width: 1080, height: 1920 },
          },
        },
      }),
      fetcher,
    });
    const uri = postRes?.uri;
    const rkey = String(uri || '').split('/').pop();
    const cleanHandle = String(account.handle || account.external_id).replace(/^@/, '');
    recordAttempt({ phase: 'publish', started_at: pubAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: uri });
    return {
      remoteId: uri,
      permalink: `https://bsky.app/profile/${cleanHandle}/post/${rkey}`,
    };
  },

  async fetchMetrics({ target, accessToken, fetcher = fetch }) {
    const cfg = getConfig().social.bluesky;
    const res = await socialFetchJson(`${cfg.pdsBase}/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(target.remote_id)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      fetcher,
    });
    const post = res?.thread?.post;
    return {
      views: null,
      likes: Number(post?.likeCount ?? 0),
      comments: Number(post?.replyCount ?? 0),
      shares: Number(post?.repostCount ?? 0),
    };
  },
};
