import { getConfig } from '../../config.js';
import { socialFetchJson } from '../http-client.js';

export const threadsConnector = {
  platform: 'threads',

  async verifyRemote({ target, accessToken, fetcher = fetch }) {
    const cid = target.remote_id || target.options?.container_id;
    if (!cid) return { exists: false };
    const cfg = getConfig().social.threads;
    const res = await socialFetchJson(`${cfg.apiBase}/${encodeURIComponent(cid)}?fields=id,status,permalink&access_token=${encodeURIComponent(accessToken)}`, {
      fetcher,
    }).catch(() => null);
    if (!res) return { exists: false };
    if (res.status === 'EXPIRED' || res.status === 'ERROR') return { exists: false, containerExpired: true };
    if (res.permalink || target.remote_id) {
      return { exists: true, published: true, remoteId: res.id || cid, permalink: res.permalink || target.permalink };
    }
    return { exists: false };
  },

  async uploadAndPublish({ target, account, accessToken, stagedMediaUrl, persistOptions, recordAttempt, isCancelled, fetcher = fetch }) {
    if (!stagedMediaUrl) throw new Error('Threads requires public S3/R2 staged media URL (CLIPSMITH_S3_* config).');
    const cfg = getConfig().social.threads;
    const uid = encodeURIComponent(account.external_id);

    const initAt = new Date().toISOString();
    let containerId = target.options?.container_id || null;
    if (!containerId) {
      const cUrl = new URL(`${cfg.apiBase}/${uid}/threads`);
      cUrl.searchParams.set('media_type', 'VIDEO');
      cUrl.searchParams.set('video_url', stagedMediaUrl);
      cUrl.searchParams.set('text', String(target.rendered_caption || target.rendered_title || '').slice(0, 500));
      cUrl.searchParams.set('access_token', accessToken);
      const created = await socialFetchJson(cUrl.toString(), { method: 'POST', fetcher });
      containerId = created.id;
      if (!containerId) throw new Error('Threads container creation failed');
      persistOptions({ container_id: containerId });
      recordAttempt({ phase: 'init', started_at: initAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: containerId });
    }

    for (let i = 0; i < 20; i++) {
      if (isCancelled?.()) throw new Error('Cancelled');
      const st = await socialFetchJson(`${cfg.apiBase}/${encodeURIComponent(containerId)}?fields=status,error_message&access_token=${encodeURIComponent(accessToken)}`, { fetcher });
      if (st.status === 'FINISHED') break;
      if (st.status === 'ERROR' || st.status === 'EXPIRED') {
        throw Object.assign(new Error(st.error_message || `Threads container ${st.status}`), { outcome: 'container_expired' });
      }
      await new Promise(r => setTimeout(r, 1500));
    }

    const pubAt = new Date().toISOString();
    const pUrl = new URL(`${cfg.apiBase}/${uid}/threads_publish`);
    pUrl.searchParams.set('creation_id', containerId);
    pUrl.searchParams.set('access_token', accessToken);
    const published = await socialFetchJson(pUrl.toString(), { method: 'POST', fetcher });
    const postId = published.id;
    const meta = await socialFetchJson(`${cfg.apiBase}/${encodeURIComponent(postId)}?fields=permalink&access_token=${encodeURIComponent(accessToken)}`, { fetcher }).catch(() => ({}));
    recordAttempt({ phase: 'publish', started_at: pubAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok', container_id: postId });
    return {
      remoteId: postId,
      permalink: meta.permalink || `https://www.threads.net/post/${postId}`,
    };
  },

  async fetchMetrics({ target, accessToken, fetcher = fetch }) {
    const cfg = getConfig().social.threads;
    const res = await socialFetchJson(
      `${cfg.apiBase}/${encodeURIComponent(target.remote_id)}/insights?metric=views,likes,replies,reposts&access_token=${encodeURIComponent(accessToken)}`,
      { fetcher }
    );
    const byName = new Map((res.data || []).map(m => [m.name, Number(m.values?.[0]?.value ?? 0)]));
    return {
      views: byName.get('views') ?? null,
      likes: byName.get('likes') ?? null,
      comments: byName.get('replies') ?? null,
      shares: byName.get('reposts') ?? null,
    };
  },
};
