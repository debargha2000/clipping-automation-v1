import fs from 'node:fs';
import { getConfig } from '../config.js';
import { getPublishTemplate, getSocialSetting } from '../db/repositories.js';
import { renderAccountVariant, resolveSafePrivacy } from './templates.js';
import { rollingQuotaRetryAt } from './quota-retry.js';
import { computeAccountQuotaSnapshot, ptMidnightUtcIso } from './scheduler-quota.js';
export { computeAccountQuotaSnapshot, platformSafetyLimits, ptMidnightUtcIso } from './scheduler-quota.js';

export function canDispatchTargetNow(db, target, account, now = new Date()) {
  if (getSocialSetting(db, 'global_paused', '0') === '1') return { ok: false, reason: 'Global social publisher is paused.' };
  if (account.status !== 'active') return { ok: false, reason: `Account status is ${account.status}.` };
  const snap = computeAccountQuotaSnapshot(db, account, now);
  if (snap.remaining <= 0) {
    const retries = [];
    if (account.platform === 'youtube') {
      if (snap.accountUsed >= snap.dailyCap) retries.push(rollingQuotaRetryAt(db, { accountId: account.id, now }));
      if (snap.used >= snap.dailyCap) {
        retries.push(ptMidnightUtcIso(new Date(Date.parse(ptMidnightUtcIso(now)) + 86_400_000)));
      }
    } else {
      retries.push(rollingQuotaRetryAt(db, { accountId: account.id, now }));
    }
    if (!retries.length) retries.push(new Date(now.getTime() + 3_600_000).toISOString());
    return { ok: false, reason: `${account.platform} safety cap reached (${snap.used}/${snap.dailyCap}).`, retryAt: new Date(Math.max(...retries.map(Date.parse))).toISOString() };
  }
  if (snap.unitCap != null && snap.unitsUsed >= snap.unitCap) {
    const tomorrow = new Date(Date.parse(ptMidnightUtcIso(now)) + 86_400_000);
    return { ok: false, reason: `YouTube unit safety cap reached (${snap.unitsUsed}/${snap.unitCap}).`, retryAt: ptMidnightUtcIso(tomorrow) };
  }
  if (snap.containerCap != null && snap.containersUsed >= snap.containerCap) {
    return { ok: false, reason: `Instagram container cap reached (${snap.containersUsed}/${snap.containerCap}).`, retryAt: rollingQuotaRetryAt(db, { accountId: account.id, now, phase: 'init' }) };
  }

  const lastPub = db.prepare(`
    SELECT MAX(COALESCE(published_at, updated_at)) AS ts
    FROM publish_targets
    WHERE account_id = ? AND id != ? AND status IN ('uploading', 'processing_remote', 'verifying', 'published')
  `).get(account.id, target.id)?.ts;
  if (lastPub) {
    const nextAllowed = Date.parse(lastPub) + Math.min(snap.minSpacingSec, 3600) * 1000;
    if (Date.now() < nextAllowed) {
      return { ok: false, reason: `Account spacing active until ${new Date(nextAllowed).toISOString()}`, retryAt: new Date(nextAllowed).toISOString() };
    }
  }
  return { ok: true, snap };
}

function deterministicJitterMs(seedStr, spacingSec) {
  let h = 0;
  for (let i = 0; i < seedStr.length; i++) h = (h * 31 + seedStr.charCodeAt(i)) >>> 0;
  const pct = ((h % 17) - 8) / 100; // -8%..+8% jitter
  return Math.round(spacingSec * 1000 * pct);
}

export function planBatchFanout(db, {
  job,
  clips,
  accounts,
  matrix = null,
  startAt = null,
  allowPublic = false,
  now = new Date(),
}) {
  const cfg = getConfig().social;
  const sortedClips = [...clips].sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
  const renderedClips = sortedClips.filter(c => c.render_status === 'rendered' && c.render_path && fs.existsSync(c.render_path) && !(c.render_check?.failures?.length));
  const activeAccounts = accounts.filter(a => a.status === 'active' && a.template?.active !== false);

  const cursorByAccount = new Map();
  const quotaByAccount = new Map();
  let ytProjectPlanned = 0;
  const baseStartMs = Math.max(now.getTime(), startAt ? Date.parse(startAt) : now.getTime());

  for (const acc of activeAccounts) {
    const snap = computeAccountQuotaSnapshot(db, acc, now);
    quotaByAccount.set(acc.id, { ...snap, plannedCount: 0 });
    const lastMs = snap.lastActivityAt ? Date.parse(snap.lastActivityAt) + snap.minSpacingSec * 1000 : baseStartMs;
    cursorByAccount.set(acc.id, Math.max(baseStartMs, lastMs));
  }

  const planned = [];
  const skipped = [];
  const total = renderedClips.length;

  for (let idx = 0; idx < renderedClips.length; idx++) {
    const clip = renderedClips[idx];
    const priorityTier = idx < Math.max(1, Math.ceil(total * 0.35)) ? 1 : idx < Math.max(2, Math.ceil(total * 0.8)) ? 2 : 3;
    const seenHashes = new Set(
      db.prepare('SELECT caption_hash FROM publish_targets WHERE clip_id = ?').all(clip.id).map(r => r.caption_hash).filter(Boolean)
    );

    for (const acc of activeAccounts) {
      if (matrix && matrix[clip.id]?.[acc.id] !== true) continue;
      if (!matrix && priorityTier === 3 && acc.template?.active === false) continue;

      const existing = db.prepare('SELECT id, status FROM publish_targets WHERE clip_id = ? AND account_id = ?').get(clip.id, acc.id);
      if (existing) {
        skipped.push({ clip_id: clip.id, account_id: acc.id, reason: `Already planned/queued (${existing.status})` });
        continue;
      }

      const q = quotaByAccount.get(acc.id);
      const ytFull = acc.platform === 'youtube' && (q.used + ytProjectPlanned) >= cfg.youtube.dailyUploadCap;
      if (q.plannedCount >= q.remaining || ytFull) {
        skipped.push({ clip_id: clip.id, account_id: acc.id, priority_tier: priorityTier, reason: 'Rolling 24h / daily safety cap reached' });
        continue;
      }

      const tpl = acc.template || getPublishTemplate(db, acc.id);
      const { renderedTitle, renderedCaption, captionHash, tags } = renderAccountVariant({
        clip, job, account: acc, template: tpl, existingHashes: seenHashes,
      });
      let privacy;
      try {
        privacy = resolveSafePrivacy({
          platform: acc.platform,
          requestedPrivacy: tpl?.privacy,
          capabilities: acc.capabilities,
          privacyLock: cfg.privacyLock,
          allowPublic,
        });
      } catch (err) {
        skipped.push({ clip_id: clip.id, account_id: acc.id, priority_tier: priorityTier, reason: err.message });
        continue;
      }
      const schedMs = cursorByAccount.get(acc.id);
      const jitteredMs = Math.max(now.getTime(), schedMs + (q.plannedCount > 0 ? deterministicJitterMs(`${clip.id}:${acc.id}`, q.minSpacingSec) : 0));
      cursorByAccount.set(acc.id, schedMs + q.minSpacingSec * 1000);
      q.plannedCount++;
      if (acc.platform === 'youtube') ytProjectPlanned++;

      planned.push({
        job_id: job.id,
        clip_id: clip.id,
        clip_hook: clip.hook,
        clip_score: clip.score,
        account_id: acc.id,
        account_handle: acc.handle || acc.display_name,
        platform: acc.platform,
        priority_tier: priorityTier,
        rendered_title: renderedTitle,
        rendered_caption: renderedCaption,
        caption_hash: captionHash,
        scheduled_at: new Date(jitteredMs).toISOString(),
        options: { privacy, tags, share_to_feed: tpl?.share_to_feed ?? true },
      });
    }
  }

  return {
    planned,
    skipped,
    unrenderedClipIds: sortedClips.filter(c => !renderedClips.includes(c)).map(c => c.id),
    quotaSummary: [...quotaByAccount.values()],
  };
}
