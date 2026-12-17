import fs from 'node:fs';
import { getConfig } from '../../config.js';
import { ProviderHttpError, parseProviderErrorBody, socialFetchJson } from '../http-client.js';

const TOKEN_BUCKETS = new Map();
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitTokenRateSlot(accountId, rpmCap = 5) {
  const now = Date.now();
  const windowMs = 60_000;
  const recent = (TOKEN_BUCKETS.get(accountId) || []).filter(ts => now - ts < windowMs);
  if (recent.length >= rpmCap) {
    const waitMs = Math.max(50, windowMs - (now - recent[0]) + 50);
    await sleep(waitMs);
  }
  const cur = (TOKEN_BUCKETS.get(accountId) || []).filter(ts => Date.now() - ts < windowMs);
  cur.push(Date.now());
  TOKEN_BUCKETS.set(accountId, cur);
}

async function uploadChunksToTikTok(uploadUrl, clipPath, chunkSize, isCancelled) {
  const totalBytes = fs.statSync(clipPath).size;
  const fd = fs.openSync(clipPath, 'r');
  try {
    let offset = 0;
    while (offset < totalBytes) {
      if (isCancelled?.()) throw new Error('Cancelled');
      const end = Math.min(totalBytes, offset + chunkSize);
      const len = end - offset;
      const buf = Buffer.allocUnsafe(len);
      fs.readSync(fd, buf, 0, len, offset);
      const res = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Range': `bytes ${offset}-${end - 1}/${totalBytes}`,
          'Content-Length': String(len),
          'Content-Type': 'video/mp4',
        },
        body: buf,
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        const parsed = parseProviderErrorBody(txt);
        throw new ProviderHttpError(parsed.message || `TikTok chunk upload HTTP ${res.status}`, { status: res.status, providerCode: parsed.code });
      }
      offset = end;
    }
  } finally {
    fs.closeSync(fd);
  }
}

export const tiktokConnector = {
  platform: 'tiktok',

  async verifyRemote({ target, account, accessToken }) {
    const publishId = target.options?.publish_id || target.remote_id;
    if (!publishId) return { exists: false };
    const cfg = getConfig().social.tiktok;
    await waitTokenRateSlot(account.id, cfg.rpmCap);
    const st = await socialFetchJson(`${cfg.apiBase}/v2/post/publish/status/fetch/`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ publish_id: publishId }),
    });
    const d = st?.data || {};
    if (d.status === 'PUBLISH_COMPLETE') {
      const pid = Array.isArray(d.publicaly_available_post_id) && d.publicaly_available_post_id[0] ? String(d.publicaly_available_post_id[0]) : publishId;
      return { exists: true, remoteId: pid, status: d.status };
    }
    return { exists: false, status: d.status, failReason: d.fail_reason || null };
  },

  async uploadAndPublish({
    target, clipPath, account, template, accessToken, stagedMediaUrl, persistOptions, recordAttempt, isCancelled, pollDelayMs = 2500,
  }) {
    const cfg = getConfig().social.tiktok;
    const opts = { ...(target.options || {}) };

    if (isCancelled?.()) throw new Error('Cancelled');
    await waitTokenRateSlot(account.id, cfg.rpmCap);
    const preAt = new Date().toISOString();
    const creator = await socialFetchJson(`${cfg.apiBase}/v2/post/publish/creator_info/query/`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json; charset=UTF-8' },
      body: '{}',
    });
    const allowedPriv = creator?.data?.privacy_level_options || ['SELF_ONLY'];
    const wantedPriv = opts.privacy || template?.privacy || 'SELF_ONLY';
    const privacyLevel = allowedPriv.includes(wantedPriv) ? wantedPriv : (allowedPriv.includes('SELF_ONLY') ? 'SELF_ONLY' : allowedPriv[0]);
    recordAttempt?.({ phase: 'precheck', started_at: preAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok' });

    let publishId = opts.publish_id || null;
    if (!publishId) {
      const size = fs.statSync(clipPath).size;
      const chunkSize = Math.min(size, 10 * 1024 * 1024);
      const totalChunkCount = Math.max(1, Math.ceil(size / Math.max(1, chunkSize)));
      const usePull = cfg.transferMode === 'PULL_FROM_URL' && Boolean(stagedMediaUrl);
      const sourceInfo = usePull
        ? { source: 'PULL_FROM_URL', video_url: stagedMediaUrl }
        : { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunkSize, total_chunk_count: totalChunkCount };

      if (isCancelled?.()) throw new Error('Cancelled');
      await waitTokenRateSlot(account.id, cfg.rpmCap);
      const initAt = new Date().toISOString();
      const initRes = await socialFetchJson(`${cfg.apiBase}/v2/post/publish/video/init/`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({
          post_info: {
            title: (target.rendered_caption || target.rendered_title || '').slice(0, 2200),
            privacy_level: privacyLevel,
            disable_duet: false,
            disable_comment: false,
            disable_stitch: false,
          },
          source_info: sourceInfo,
        }),
      });
      publishId = initRes?.data?.publish_id;
      const uploadUrl = initRes?.data?.upload_url;
      if (!publishId) throw new Error('TikTok publish init returned no publish_id.');
      opts.publish_id = publishId;
      persistOptions?.(opts);
      recordAttempt?.({ phase: 'init', started_at: initAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: publishId });

      if (!usePull) {
        if (!uploadUrl) throw new Error('TikTok FILE_UPLOAD missing upload_url.');
        const upAt = new Date().toISOString();
        await uploadChunksToTikTok(uploadUrl, clipPath, chunkSize, isCancelled);
        recordAttempt?.({ phase: 'media_upload', started_at: upAt, finished_at: new Date().toISOString(), http_status: 201, outcome: 'ok', container_id: publishId });
      }
    }

    const pollAt = new Date().toISOString();
    for (let i = 0; i < 30; i++) {
      if (isCancelled?.()) throw new Error('Cancelled');
      const v = await this.verifyRemote({ target: { ...target, options: opts, remote_id: publishId }, account, accessToken });
      if (v.exists) {
        recordAttempt?.({ phase: 'poll', started_at: pollAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: publishId });
        return { remoteId: v.remoteId, permalink: null, containerId: publishId };
      }
      if (v.status === 'FAILED') {
        delete opts.publish_id;
        persistOptions?.(opts);
        throw new ProviderHttpError(`TikTok publish failed: ${v.failReason || 'unknown'}`, { status: 400, providerCode: v.failReason, outcome: 'transient_error' });
      }
      await sleep(pollDelayMs);
    }
    throw new ProviderHttpError(`TikTok publish ${publishId} still processing.`, { status: 408, outcome: 'transient_error' });
  },
};
