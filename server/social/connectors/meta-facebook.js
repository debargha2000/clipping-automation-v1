import fs from 'node:fs';
import { getConfig } from '../../config.js';
import { ProviderHttpError, parseProviderErrorBody, pickMetricCount, socialFetchJson } from '../http-client.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

export const facebookConnector = {
  platform: 'facebook',

  async verifyRemote({ target, accessToken }) {
    const videoId = target.remote_id || target.options?.video_id;
    if (!videoId) return { exists: false };
    const cfg = getConfig().social.meta;
    let data = null;
    try {
      data = await socialFetchJson(
        `${cfg.graphBase}/${encodeURIComponent(videoId)}?fields=id,permalink_url,status&access_token=${encodeURIComponent(accessToken)}`
      );
    } catch (err) {
      if (target.options?.finish_attempted && !target.options?.finish_completed) {
        return { exists: false, uncertain: true, error: err?.message };
      }
      throw err;
    }
    if (!data?.id) {
      return target.options?.finish_attempted && !target.options?.finish_completed
        ? { exists: false, uncertain: true }
        : { exists: false };
    }
    const videoStatus = String(data.status?.video_status || data.status?.publishing_phase?.status || '').toLowerCase();
    if (videoStatus === 'error' || videoStatus === 'failed') {
      return { exists: false, failed: true, error: `Facebook Reel ${videoId} status: ${videoStatus}` };
    }
    if (videoStatus && !['ready', 'published', 'complete'].includes(videoStatus) && !data.permalink_url) {
      return { exists: false, processing: true };
    }
    return {
      exists: true,
      remoteId: data.id,
      permalink: data.permalink_url ? (data.permalink_url.startsWith('http') ? data.permalink_url : `https://www.facebook.com${data.permalink_url}`) : null,
      published: target.options?.requested_video_state === 'UNPUBLISHED' ? false : undefined,
    };
  },

  async fetchMetrics({ target, accessToken }) {
    if (!target.remote_id) return null;
    const cfg = getConfig().social.meta;
    const data = await socialFetchJson(
      `${cfg.graphBase}/${encodeURIComponent(target.remote_id)}?fields=views,likes.summary(true),comments.summary(true)&access_token=${encodeURIComponent(accessToken)}`
    );
    if (!data) return null;
    return {
      views: pickMetricCount(data.views),
      likes: pickMetricCount(data.likes?.summary?.total_count),
      comments: pickMetricCount(data.comments?.summary?.total_count),
      shares: null,
    };
  },

  async uploadAndPublish({
    target, clipPath, account, template, accessToken, stagedMediaUrl, persistOptions, recordAttempt, isCancelled, pollDelayMs = 2000,
  }) {
    const cfg = getConfig().social.meta;
    const opts = { ...(target.options || {}) };
    let videoId = opts.video_id || null;
    let uploadUrl = opts.upload_url || null;

    if (!videoId || !uploadUrl) {
      if (isCancelled?.()) throw new Error('Cancelled');
      const initAt = new Date().toISOString();
      const started = await socialFetchJson(`${cfg.graphBase}/${encodeURIComponent(account.external_id)}/video_reels`, {
        method: 'POST',
        body: new URLSearchParams({ upload_phase: 'start', access_token: accessToken }),
      });
      videoId = started.video_id;
      uploadUrl = started.upload_url;
      if (!videoId || !uploadUrl) throw new Error('Facebook Reels upload start returned invalid payload.');
      opts.video_id = videoId;
      opts.upload_url = uploadUrl;
      persistOptions?.(opts);
      recordAttempt?.({ phase: 'init', started_at: initAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: videoId });
    }

    if (!opts.transferred) {
      if (isCancelled?.()) throw new Error('Cancelled');
      const upAt = new Date().toISOString();
      const headers = { Authorization: `OAuth ${accessToken}` };
      let fetchOpts;
      if (stagedMediaUrl) {
        fetchOpts = { method: 'POST', headers: { ...headers, file_url: stagedMediaUrl }, signal: AbortSignal.timeout(180_000) };
      } else {
        const size = fs.statSync(clipPath).size;
        fetchOpts = {
          method: 'POST',
          headers: { ...headers, offset: '0', file_size: String(size), 'Content-Type': 'application/octet-stream' },
          body: fs.createReadStream(clipPath),
          duplex: 'half',
          signal: AbortSignal.timeout(300_000),
        };
      }
      const upRes = await fetch(uploadUrl, fetchOpts);
      const upJson = await upRes.json().catch(() => ({}));
      if (!upRes.ok || upJson?.success === false) {
        const msg = upJson?.error?.message || `Facebook Reels transfer failed (${upRes.status})`;
        const code = upJson?.error?.code != null ? String(upJson.error.code) : parseProviderErrorBody(JSON.stringify(upJson)).code;
        throw new ProviderHttpError(msg, { status: upRes.status, providerCode: code });
      }
      opts.transferred = true;
      persistOptions?.(opts);
      recordAttempt?.({ phase: 'media_upload', started_at: upAt, finished_at: new Date().toISOString(), http_status: upRes.status, outcome: 'ok', container_id: videoId });
    }

    const state = (opts.privacy || template?.privacy) === 'PUBLISHED' ? 'PUBLISHED' : 'UNPUBLISHED';
    if (opts.finish_attempted) {
      if (!opts.finish_completed) throw new ProviderHttpError('Facebook finish outcome is uncertain; verify the Page before retrying.', { status: 409, outcome: 'permanent_error', providerCode: 'OUTCOME_UNCERTAIN' });
      if (opts.requested_video_state === 'UNPUBLISHED') {
        return { status: 'paused', remoteId: videoId, lastErrorCode: 'REMOTE_UNPUBLISHED', lastError: 'Facebook finalized this Reel as unpublished. Review the account privacy template before retrying.' };
      }
      const verified = await this.verifyRemote({ target: { remote_id: videoId, options: opts }, accessToken });
      if (verified.exists) return { remoteId: videoId, permalink: verified.permalink, containerId: videoId };
      throw new ProviderHttpError(`Facebook Reel ${videoId} is not yet visible after finish.`, { status: 408, outcome: 'transient_error' });
    }
    if (isCancelled?.()) throw new Error('Cancelled');
    const finAt = new Date().toISOString();
    opts.finish_attempted = true;
    opts.requested_video_state = state;
    persistOptions?.(opts);
    try {
      const finRes = await socialFetchJson(`${cfg.graphBase}/${encodeURIComponent(account.external_id)}/video_reels`, {
        method: 'POST',
        body: new URLSearchParams({
          upload_phase: 'finish',
          video_id: videoId,
          video_state: state,
          description: (target.rendered_caption || '').slice(0, 2200),
          access_token: accessToken,
        }),
      });
      if (finRes?.success === false) {
        throw new ProviderHttpError('Facebook finish request returned success=false.', { status: 400, outcome: 'permanent_error' });
      }
    } catch (err) {
      if (err?.outcome === 'permanent_error' || (err?.httpStatus >= 400 && err?.httpStatus < 500 && err?.outcome !== 'rate_limited')) {
        opts.finish_attempted = false;
        persistOptions?.(opts);
      }
      throw err;
    }
    opts.finish_completed = true;
    persistOptions?.(opts);
    recordAttempt?.({ phase: 'publish', started_at: finAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: videoId });
    if (state === 'UNPUBLISHED') {
      return { status: 'paused', remoteId: videoId, lastErrorCode: 'REMOTE_UNPUBLISHED', lastError: 'Facebook finalized this Reel as unpublished. Review the account privacy template before retrying.' };
    }

    for (let i = 0; i < 20; i++) {
      const v = await this.verifyRemote({ target: { remote_id: videoId }, accessToken }).catch(() => ({ exists: false }));
      if (v.exists) return { remoteId: videoId, permalink: v.permalink, containerId: videoId };
      await sleep(pollDelayMs);
    }
    throw new ProviderHttpError(`Facebook Reel ${videoId} is still processing after finish.`, { status: 408, outcome: 'transient_error' });
  },
};
