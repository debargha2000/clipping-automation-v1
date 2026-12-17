import fs from 'node:fs';
import { getConfig } from '../../config.js';
import { socialFetchJson } from '../http-client.js';

export const linkedinConnector = {
  platform: 'linkedin',

  async verifyRemote({ target, account, accessToken, fetcher = fetch }) {
    const remoteId = target.remote_id;
    if (!remoteId) return { exists: false };
    const cfg = getConfig().social.linkedin;
    const res = await socialFetchJson(`${cfg.apiBase}/rest/posts/${encodeURIComponent(remoteId)}`, {
      headers: { Authorization: `Bearer ${accessToken}`, 'LinkedIn-Version': '202502', 'X-Restli-Protocol-Version': '2.0.0' },
      fetcher,
    }).catch(() => null);
    if (res?.id) {
      return { exists: true, published: true, remoteId: res.id, permalink: `https://www.linkedin.com/feed/update/${res.id}/` };
    }
    return { exists: false, uncertain: !account };
  },

  async uploadAndPublish({ target, clipPath, account, accessToken, persistOptions, recordAttempt, isCancelled, fetcher = fetch }) {
    const cfg = getConfig().social.linkedin;
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'LinkedIn-Version': '202502',
      'X-Restli-Protocol-Version': '2.0.0',
    };
    const fileSize = fs.statSync(clipPath).size;
    const ownerUrn = account.external_id.startsWith('urn:') ? account.external_id : `urn:li:person:${account.external_id}`;

    const initAt = new Date().toISOString();
    const initRes = await socialFetchJson(`${cfg.apiBase}/rest/videos?action=initializeUpload`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ initializeUploadRequest: { owner: ownerUrn, fileSizeBytes: fileSize, uploadCaptions: false } }),
      fetcher,
    });
    const videoUrn = initRes?.value?.video;
    const uploadUrl = initRes?.value?.uploadInstructions?.[0]?.uploadUrl;
    if (!videoUrn || !uploadUrl) throw new Error('LinkedIn initializeUpload did not return video URN or uploadUrl');
    recordAttempt({ phase: 'init', started_at: initAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: videoUrn });
    persistOptions({ video_urn: videoUrn });

    if (isCancelled?.()) throw new Error('Cancelled');
    const upAt = new Date().toISOString();
    const upRes = await fetcher(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'video/mp4', Authorization: `Bearer ${accessToken}` },
      body: fs.readFileSync(clipPath),
    });
    if (!upRes.ok) throw Object.assign(new Error(`LinkedIn video binary upload failed (${upRes.status})`), { httpStatus: upRes.status });
    const etag = upRes.headers?.get?.('etag') || 'etag-1';
    recordAttempt({ phase: 'media_upload', started_at: upAt, finished_at: new Date().toISOString(), http_status: upRes.status, outcome: 'ok', container_id: videoUrn });

    await socialFetchJson(`${cfg.apiBase}/rest/videos?action=finalizeUpload`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ finalizeUploadRequest: { video: videoUrn, uploadToken: '', uploadedPartIds: [etag.replace(/"/g, '')] } }),
      fetcher,
    });

    const pubAt = new Date().toISOString();
    const vis = target.options?.privacy === 'CONNECTIONS' ? 'CONNECTIONS' : target.options?.privacy === 'private' ? 'CONNECTIONS' : 'PUBLIC';
    const postRes = await fetcher(`${cfg.apiBase}/rest/posts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        author: ownerUrn,
        commentary: String(target.rendered_caption || target.rendered_title || '').slice(0, 3000),
        visibility: vis,
        distribution: { feedDistribution: 'MAIN_FEED' },
        content: { media: { title: String(target.rendered_title || '').slice(0, 100), id: videoUrn } },
        lifecycleState: 'PUBLISHED',
      }),
    });
    if (!postRes.ok) throw Object.assign(new Error(`LinkedIn post creation failed (${postRes.status})`), { httpStatus: postRes.status });
    const postUrn = postRes.headers?.get?.('x-restli-id') || videoUrn;
    recordAttempt({ phase: 'publish', started_at: pubAt, finished_at: new Date().toISOString(), http_status: postRes.status, outcome: 'ok', container_id: postUrn });
    return {
      remoteId: postUrn,
      permalink: `https://www.linkedin.com/feed/update/${postUrn}/`,
    };
  },

  async fetchMetrics({ target, accessToken, fetcher = fetch }) {
    const cfg = getConfig().social.linkedin;
    const data = await socialFetchJson(`${cfg.apiBase}/rest/socialMetadata/${encodeURIComponent(target.remote_id)}`, {
      headers: { Authorization: `Bearer ${accessToken}`, 'LinkedIn-Version': '202502' },
      fetcher,
    });
    const likes = Object.values(data?.reactionSummaries || {}).reduce((s, r) => s + Number(r?.count || 0), 0);
    return {
      views: null,
      likes,
      comments: Number(data?.commentSummary?.count || 0),
      shares: null,
    };
  },
};
