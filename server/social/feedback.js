import { getConfig } from '../config.js';
import { withTransaction } from '../db/connection.js';
import {
  getClipById,
  getPublishTarget,
  getSocialAccount,
  insertPublishMetric,
  summarizeFleetYield,
} from '../db/repositories.js';
import { recordClipFeedbackAndLearn } from '../hermes/memory.js';
import { getConnector } from './connectors/index.js';
import { refreshProviderAccessToken } from './oauth-providers.js';
import { getValidAccessToken, redactSecretText } from './vault.js';

export function recordPublishTargetMetrics(db, {
  targetId,
  views = null,
  likes = null,
  comments = null,
  shares = null,
  retention_pct = null,
  ctr_pct = null,
  viewer_rating = null,
  source = 'manual',
}) {
  const target = getPublishTarget(db, targetId);
  if (!target) throw new Error('Publish target not found.');
  const clip = getClipById(db, target.clip_id);
  if (!clip) throw new Error('Clip for publish target not found.');

  return withTransaction(db, () => {
    const priorForClip = db.prepare('SELECT COUNT(*) AS c FROM publish_metrics WHERE clip_id = ?').get(clip.id).c;
    const metricId = insertPublishMetric(db, {
      target_id: target.id,
      clip_id: clip.id,
      account_id: target.account_id,
      platform: target.platform,
      views,
      likes,
      comments,
      shares,
      retention_pct,
      ctr_pct,
      viewer_rating,
      source,
    });

    // Weight subsequent cross-posted metrics lower so multi-account posts do not inflate tag sample counts linearly.
    const outcomeScale = priorForClip === 0 ? 0.8 : 0.35;
    const memoryUpdates = recordClipFeedbackAndLearn(db, clip, {
      decision: 'metrics',
      views,
      retention_pct,
      ctr_pct,
      viewer_rating,
      outcomeScale,
      accountId: target.account_id,
      platform: target.platform,
      notes: `publish:${target.platform}`,
    });

    return {
      metricId,
      targetId: target.id,
      clipId: clip.id,
      memoryUpdates,
      fleetYield: summarizeFleetYield(db, 30),
    };
  });
}

function sameMetricCount(a, b) {
  return (a ?? null) === (b ?? null);
}

/**
 * Pulls latest post views/likes/comments from connected platform APIs for published targets
 * and records changed snapshots into `publish_metrics` + `hermes_memory`.
 */
export async function syncPublishedTargetMetrics(db, { targetId = null, limit = 25 } = {}) {
  const cfg = getConfig().social;
  const rows = targetId
    ? [getPublishTarget(db, targetId)].filter(Boolean)
    : db.prepare(`
        SELECT id FROM publish_targets
        WHERE status = 'published' AND remote_id IS NOT NULL
        ORDER BY COALESCE(published_at, updated_at) DESC
        LIMIT ?
      `).all(Math.max(1, Math.min(100, Number(limit) || 25))).map(r => getPublishTarget(db, r.id));

  let checked = 0;
  let updated = 0;
  let skipped = 0;
  const errors = [];

  for (const target of rows) {
    if (!target || target.status !== 'published' || !target.remote_id) continue;
    const connector = getConnector(target.platform);
    if (typeof connector.fetchMetrics !== 'function') {
      skipped++;
      continue;
    }
    const account = getSocialAccount(db, target.account_id);
    if (!account || account.status !== 'active') {
      skipped++;
      continue;
    }
    checked++;
    try {
      const accessToken = await getValidAccessToken(db, account, (acc, rt) => refreshProviderAccessToken(acc, rt, cfg));
      const metrics = await connector.fetchMetrics({ target, account, accessToken });
      if (!metrics || (metrics.views == null && metrics.likes == null && metrics.comments == null && metrics.shares == null)) {
        skipped++;
        continue;
      }
      const prev = db.prepare(
        'SELECT views, likes, comments, shares FROM publish_metrics WHERE target_id = ? ORDER BY captured_at DESC LIMIT 1'
      ).get(target.id);
      if (
        prev
        && sameMetricCount(prev.views, metrics.views)
        && sameMetricCount(prev.likes, metrics.likes)
        && sameMetricCount(prev.comments, metrics.comments)
        && sameMetricCount(prev.shares, metrics.shares)
      ) {
        skipped++;
        continue;
      }
      recordPublishTargetMetrics(db, {
        targetId: target.id,
        views: metrics.views,
        likes: metrics.likes,
        comments: metrics.comments,
        shares: metrics.shares,
        source: 'api_sync',
      });
      updated++;
    } catch (err) {
      errors.push({ targetId: target.id, platform: target.platform, error: redactSecretText(err?.message || 'Metrics sync failed') });
    }
  }
  return { checked, updated, skipped, errors };
}
