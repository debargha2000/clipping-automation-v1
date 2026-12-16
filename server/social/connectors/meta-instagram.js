import { getConfig } from '../../config.js';
import { ProviderHttpError, pickMetricCount, socialFetchJson } from '../http-client.js';
import { normalizeCaptionForHash } from '../templates.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

export const instagramConnector = {
  platform: 'instagram',

  async probeQuota({ account, accessToken }) {
    const cfg = getConfig().social.meta;
    const data = await socialFetchJson(
      `${cfg.graphBase}/${encodeURIComponent(account.external_id)}/content_publishing_limit?fields=quota_usage,config&access_token=${encodeURIComponent(accessToken)}`
    );
    const entry = Array.isArray(data?.data) ? data.data[0] : data;
    return {
      used: Number(entry?.quota_usage ?? 0),
      total: Number(entry?.config?.quota_total ?? cfg.igDailyCap),
    };
  },

  async verifyRemote({ target, account, accessToken }) {
    const cfg = getConfig().social.meta;
    const mediaId = target.remote_id || target.options?.published_media_id;
    if (mediaId) {
      const data = await socialFetchJson(
        `${cfg.graphBase}/${encodeURIComponent(mediaId)}?fields=id,permalink,media_product_type&access_token=${encodeURIComponent(accessToken)}`
      );
      if (!data?.id) return { exists: false };
      return { exists: true, remoteId: data.id, permalink: data.permalink || null };
    }
    const containerId = target.options?.container_id;
    if (containerId) {
      const st = await socialFetchJson(
        `${cfg.graphBase}/${encodeURIComponent(containerId)}?fields=id,status_code,status&access_token=${encodeURIComponent(accessToken)}`
      ).catch(() => null);
      const code = String(st?.status_code || '').toUpperCase();
      if (code === 'PUBLISHED' && account?.external_id) {
        const list = await socialFetchJson(
          `${cfg.graphBase}/${encodeURIComponent(account.external_id)}/media?fields=id,caption,permalink&limit=10&access_token=${encodeURIComponent(accessToken)}`
        ).catch(() => null);
        const want = normalizeCaptionForHash((target.rendered_caption || '').slice(0, 2200));
        const matches = (list?.data || []).filter(m => want && normalizeCaptionForHash(m?.caption || '') === want);
        if (matches.length === 1 && matches[0]?.id) {
          return { exists: true, remoteId: matches[0].id, permalink: matches[0].permalink || null };
        }
        return { exists: false, uncertain: true, containerId };
      }
      if (code === 'PUBLISHED') return { exists: false, uncertain: true, containerId };
      if ((code === 'EXPIRED' || code === 'ERROR') && !target.options?.publish_attempted) {
        return { exists: false, containerExpired: true };
      }
    }
    return { exists: false, uncertain: Boolean(target.options?.publish_attempted) };
  },

  async fetchMetrics({ target, accessToken }) {
    if (!target.remote_id) return null;
    const cfg = getConfig().social.meta;
    const media = await socialFetchJson(
      `${cfg.graphBase}/${encodeURIComponent(target.remote_id)}?fields=like_count,comments_count&access_token=${encodeURIComponent(accessToken)}`
    );
    const ins = await socialFetchJson(
      `${cfg.graphBase}/${encodeURIComponent(target.remote_id)}/insights?metric=plays,shares&access_token=${encodeURIComponent(accessToken)}`
    ).catch(() => null);
    const insVal = name => (ins?.data || []).find(m => m?.name === name)?.values?.[0]?.value;
    return {
      views: pickMetricCount(insVal('plays')),
      likes: pickMetricCount(media?.like_count),
      comments: pickMetricCount(media?.comments_count),
      shares: pickMetricCount(insVal('shares')),
    };
  },

  async uploadAndPublish({
    target, account, template, accessToken, stagedMediaUrl, persistOptions, recordAttempt, isCancelled, pollDelayMs = 2500,
  }) {
    const cfg = getConfig().social.meta;
    const opts = { ...(target.options || {}) };

    if (opts.published_media_id) {
      const verified = await this.verifyRemote({ target: { remote_id: opts.published_media_id }, accessToken });
      if (!verified.exists) throw new ProviderHttpError(`Instagram post ${opts.published_media_id} is not visible yet.`, { status: 408, outcome: 'transient_error' });
      return { remoteId: opts.published_media_id, permalink: verified.permalink || null, containerId: opts.container_id };
    }

    const quota = await this.probeQuota({ account, accessToken }).catch(() => null);
    if (quota && quota.used >= cfg.igDailyCap) {
      throw new ProviderHttpError(`Instagram live quota reached (${quota.used}/${cfg.igDailyCap})`, { status: 429, providerCode: '4', outcome: 'rate_limited' });
    }

    let containerId = opts.container_id || null;
    if (!containerId) {
      if (isCancelled?.()) throw new Error('Cancelled');
      if (!stagedMediaUrl) throw new Error('Instagram publishing requires staged public media URL.');
      const initAt = new Date().toISOString();
      const shareToFeed = opts.share_to_feed ?? template?.share_to_feed ?? true;
      const form = new URLSearchParams({
        media_type: 'REELS',
        video_url: stagedMediaUrl,
        caption: (target.rendered_caption || '').slice(0, 2200),
        share_to_feed: shareToFeed ? 'true' : 'false',
        access_token: accessToken,
      });
      const created = await socialFetchJson(`${cfg.graphBase}/${encodeURIComponent(account.external_id)}/media`, {
        method: 'POST',
        body: form,
      });
      containerId = created.id;
      if (!containerId) throw new Error('Instagram media container creation returned no ID.');
      opts.container_id = containerId;
      persistOptions?.(opts);
      recordAttempt?.({ phase: 'init', started_at: initAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: containerId });
    }

    const pollStart = new Date().toISOString();
    let ready = false;
    for (let i = 0; i < 40; i++) {
      if (isCancelled?.()) throw new Error('Cancelled');
      const st = await socialFetchJson(
        `${cfg.graphBase}/${encodeURIComponent(containerId)}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`
      );
      const code = String(st?.status_code || '').toUpperCase();
      if (code === 'FINISHED' || code === 'PUBLISHED') {
        ready = true;
        break;
      }
      if (code === 'ERROR' || code === 'EXPIRED') {
        delete opts.container_id;
        persistOptions?.(opts);
        throw new ProviderHttpError(`Instagram container ${containerId} ${code}: ${st?.status || ''}`, {
          status: 400,
          providerCode: code,
          outcome: code === 'EXPIRED' ? 'container_expired' : 'transient_error',
        });
      }
      await sleep(Math.min(12_000, pollDelayMs * (i < 3 ? 1 : 2)));
    }
    if (!ready) throw new ProviderHttpError(`Instagram container ${containerId} still processing after timeout.`, { status: 408, outcome: 'transient_error' });
    recordAttempt?.({ phase: 'poll', started_at: pollStart, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: containerId });

    if (isCancelled?.()) throw new Error('Cancelled');
    const pubAt = new Date().toISOString();
    opts.publish_attempted = true;
    persistOptions?.(opts);
    const pub = await socialFetchJson(`${cfg.graphBase}/${encodeURIComponent(account.external_id)}/media_publish`, {
      method: 'POST',
      body: new URLSearchParams({ creation_id: containerId, access_token: accessToken }),
    });
    if (!pub?.id) throw new Error('Instagram media_publish returned no media ID.');
    opts.published_media_id = pub.id;
    persistOptions?.(opts);
    recordAttempt?.({ phase: 'publish', started_at: pubAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: containerId });

    const verified = await this.verifyRemote({ target: { remote_id: pub.id }, accessToken });
    return { remoteId: pub.id, permalink: verified.permalink || null, containerId };
  },
};
