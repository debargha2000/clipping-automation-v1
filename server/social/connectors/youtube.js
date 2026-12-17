import fs from 'node:fs';
import { getConfig } from '../../config.js';
import { ProviderHttpError, parseProviderErrorBody, pickMetricCount, socialFetchJson } from '../http-client.js';

const CHUNK_BYTES = 8 * 1024 * 1024;

function parseResumeRangeEnd(rangeHeader) {
  const m = /bytes=\d+-(\d+)/i.exec(String(rangeHeader || ''));
  return m ? Number(m[1]) + 1 : null;
}

async function uploadResumableFile({ uploadUrl, clipPath, accessToken, isCancelled, onProgress }) {
  const totalBytes = fs.statSync(clipPath).size;
  let offset = 0;
  const fd = fs.openSync(clipPath, 'r');
  try {
    while (offset < totalBytes) {
      if (isCancelled?.()) throw new Error('Cancelled');
      const end = Math.min(totalBytes, offset + CHUNK_BYTES);
      const len = end - offset;
      const buf = Buffer.allocUnsafe(len);
      fs.readSync(fd, buf, 0, len, offset);

      const res = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Length': String(len),
          'Content-Range': `bytes ${offset}-${end - 1}/${totalBytes}`,
          'Content-Type': 'video/mp4',
        },
        body: buf,
        signal: AbortSignal.timeout(120_000),
      });

      if (res.status === 308) {
        const nextOff = parseResumeRangeEnd(res.headers.get('range'));
        offset = nextOff != null ? nextOff : end;
        onProgress?.(Math.min(0.95, offset / Math.max(1, totalBytes)));
        continue;
      }
      const txt = await res.text();
      if (!res.ok) {
        const parsed = parseProviderErrorBody(txt);
        throw new ProviderHttpError(parsed.message || `YouTube chunk upload HTTP ${res.status}`, { status: res.status, providerCode: parsed.code });
      }
      onProgress?.(1);
      return JSON.parse(txt || '{}');
    }
    throw new Error('YouTube resumable upload reached EOF without final response.');
  } finally {
    fs.closeSync(fd);
  }
}

export const youtubeConnector = {
  platform: 'youtube',

  async verifyRemote({ target, accessToken }) {
    const videoId = target.remote_id || target.options?.video_id;
    if (!videoId) return { exists: false };
    const cfg = getConfig().social.youtube;
    const data = await socialFetchJson(`${cfg.apiBase}/youtube/v3/videos?part=status,snippet&id=${encodeURIComponent(videoId)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const item = data?.items?.[0];
    if (!item) return { exists: false };
    return {
      exists: true,
      remoteId: item.id,
      permalink: `https://youtube.com/shorts/${item.id}`,
      visibility: item.status?.privacyStatus,
    };
  },

  async fetchMetrics({ target, accessToken }) {
    if (!target.remote_id) return null;
    const cfg = getConfig().social.youtube;
    const data = await socialFetchJson(`${cfg.apiBase}/youtube/v3/videos?part=statistics&id=${encodeURIComponent(target.remote_id)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const st = data?.items?.[0]?.statistics;
    if (!st) return null;
    return {
      views: pickMetricCount(st.viewCount),
      likes: pickMetricCount(st.likeCount),
      comments: pickMetricCount(st.commentCount),
      shares: null,
    };
  },

  async uploadAndPublish({ target, clipPath, template, accessToken, persistOptions, recordAttempt, onProgress, isCancelled }) {
    const cfg = getConfig().social.youtube;
    const opts = target.options || {};
    const size = fs.statSync(clipPath).size;
    let uploadUrl = opts.upload_uri || null;

    if (!uploadUrl) {
      if (isCancelled?.()) throw new Error('Cancelled');
      const initAt = new Date().toISOString();
      const privacy = ['private', 'unlisted', 'public'].includes(opts.privacy || template?.privacy)
        ? (opts.privacy || template.privacy)
        : 'unlisted';
      const metaBody = {
        snippet: {
          title: (target.rendered_title || 'Clip').slice(0, 100),
          description: (target.rendered_caption || '').slice(0, 5000),
          tags: Array.isArray(opts.tags) ? opts.tags.slice(0, 15) : [],
          categoryId: opts.categoryId || '22',
        },
        status: {
          privacyStatus: privacy,
          selfDeclaredMadeForKids: false,
        },
      };

      const initRes = await fetch(`${cfg.apiBase}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Length': String(size),
          'X-Upload-Content-Type': 'video/mp4',
        },
        body: JSON.stringify(metaBody),
        signal: AbortSignal.timeout(30_000),
      });
      if (!initRes.ok) {
        const errTxt = await initRes.text().catch(() => '');
        const parsed = parseProviderErrorBody(errTxt);
        throw new ProviderHttpError(parsed.message || `YouTube init HTTP ${initRes.status}`, { status: initRes.status, providerCode: parsed.code });
      }
      uploadUrl = initRes.headers.get('location');
      if (!uploadUrl) throw new Error('YouTube resumable init omitted Location header.');
      persistOptions?.({ ...opts, upload_uri: uploadUrl });
      recordAttempt?.({ phase: 'init', started_at: initAt, finished_at: new Date().toISOString(), http_status: initRes.status, quota_units: 1, outcome: 'ok' });
    }

    if (isCancelled?.()) throw new Error('Cancelled');
    const upStart = new Date().toISOString();
    const video = await uploadResumableFile({ uploadUrl, clipPath, accessToken, isCancelled, onProgress });
    if (!video?.id) throw new Error('YouTube upload completed without returning video ID.');
    const savedOptions = { ...opts, video_id: video.id };
    delete savedOptions.upload_uri;
    persistOptions?.(savedOptions);
    recordAttempt?.({ phase: 'media_upload', started_at: upStart, finished_at: new Date().toISOString(), http_status: 200, quota_units: 0, outcome: 'ok' });

    const verStart = new Date().toISOString();
    const verified = await this.verifyRemote({ target: { remote_id: video.id }, accessToken });
    if (!verified.exists) throw new Error(`YouTube video ${video.id} failed visibility verification.`);
    recordAttempt?.({ phase: 'verify', started_at: verStart, finished_at: new Date().toISOString(), http_status: 200, quota_units: 1, outcome: 'ok' });

    return {
      remoteId: video.id,
      permalink: verified.permalink,
      quotaUnits: 2,
    };
  },
};
