import { getConfig } from '../config.js';
import { getPublishTemplate } from '../db/repositories.js';

export function ptMidnightUtcIso(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = t => parts.find(p => p.type === t)?.value;
  const y = Number(get('year'));
  const m = Number(get('month'));
  const d = Number(get('day'));
  for (const offsetHours of [8, 7]) {
    const cand = new Date(Date.UTC(y, m - 1, d, offsetHours, 0, 0));
    const check = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour12: false, hour: '2-digit' }).format(cand);
    if (check === '00' || check === '24') return cand.toISOString();
  }
  return new Date(Date.UTC(y, m - 1, d, 8, 0, 0)).toISOString();
}

function platformSafetyLimits(platform, template = null, cfg = getConfig().social) {
  const capByPlatform = {
    youtube: cfg.youtube.dailyUploadCap,
    instagram: cfg.meta.igDailyCap,
    facebook: cfg.meta.fbDailyCap,
    tiktok: cfg.tiktok.dailyPostCap,
    linkedin: cfg.linkedin.dailyPostCap,
    threads: cfg.threads.dailyPostCap,
    bluesky: cfg.bluesky.dailyPostCap,
    x: cfg.x.dailyPostCap,
  };
  let dailyCap = capByPlatform[platform] ?? 25;
  if (template?.daily_cap_override > 0) {
    dailyCap = Math.min(dailyCap, Number(template.daily_cap_override));
  }
  return {
    dailyCap,
    minSpacingSec: Math.max(60, Number(template?.min_spacing_sec ?? 7200)),
  };
}

export function computeAccountQuotaSnapshot(db, account, now = new Date()) {
  const cfg = getConfig().social;
  const template = getPublishTemplate(db, account.id);
  const { dailyCap, minSpacingSec } = platformSafetyLimits(account.platform, template, cfg);
  const rollingCutoff = new Date(now.getTime() - 86_400_000).toISOString();

  const acctUsed = db.prepare(`
    SELECT COUNT(*) AS c FROM publish_targets
    WHERE account_id = ?
      AND status IN ('uploading', 'processing_remote', 'verifying', 'published')
      AND COALESCE(published_at, updated_at) >= ?
  `).get(account.id, rollingCutoff).c;

  let projectUsed = acctUsed;
  let unitsUsed = 0;
  let unitCap = null;
  let windowType = 'rolling_24h';
  if (account.platform === 'youtube') {
    windowType = 'pt_midnight';
    const ptStart = ptMidnightUtcIso(now);
    projectUsed = db.prepare(`
      SELECT COUNT(*) AS c FROM publish_targets
      WHERE platform = 'youtube'
        AND status IN ('uploading', 'processing_remote', 'verifying', 'published')
        AND COALESCE(published_at, updated_at) >= ?
    `).get(ptStart).c;
    unitsUsed = Number(db.prepare(`
      SELECT COALESCE(SUM(pa.quota_units), 0) AS u
      FROM publish_attempts pa
      JOIN publish_targets pt ON pt.id = pa.target_id
      WHERE pt.platform = 'youtube' AND pa.started_at >= ?
    `).get(ptStart).u || 0);
    unitCap = cfg.youtube.dailyUnitCap;
  }

  let containersUsed = null;
  let containerCap = null;
  if (account.platform === 'instagram') {
    containerCap = cfg.meta.igContainerCap;
    containersUsed = db.prepare(`
      SELECT COUNT(*) AS c FROM publish_attempts pa
      JOIN publish_targets pt ON pt.id = pa.target_id
      WHERE pt.account_id = ? AND pa.phase = 'init' AND pa.started_at >= ?
    `).get(account.id, rollingCutoff).c;
  }

  const scheduledQueued = db.prepare(`
    SELECT COUNT(*) AS c FROM publish_targets
    WHERE account_id = ? AND status IN ('pending', 'scheduled', 'failed')
  `).get(account.id).c;

  const lastRow = db.prepare(`
    SELECT MAX(COALESCE(published_at, scheduled_at, updated_at)) AS last_ts
    FROM publish_targets
    WHERE account_id = ? AND status IN ('scheduled', 'uploading', 'processing_remote', 'verifying', 'published')
  `).get(account.id);

  const effectiveUsed = account.platform === 'youtube' ? Math.max(acctUsed, projectUsed) : acctUsed;
  return {
    accountId: account.id,
    platform: account.platform,
    windowType,
    used: effectiveUsed,
    accountUsed: acctUsed,
    dailyCap,
    remaining: Math.max(0, dailyCap - effectiveUsed),
    queued: scheduledQueued,
    unitsUsed,
    unitCap,
    containersUsed,
    containerCap,
    minSpacingSec,
    lastActivityAt: lastRow?.last_ts || null,
    quotaSource: account.platform === 'instagram' ? 'configured_cap_plus_live_probe' : 'configured_safety_cap',
    quotaSourceLabel: account.platform === 'instagram'
      ? 'Configured cap (live IG quota verified at publish)'
      : 'Configured safety cap (not official provider limit)',
  };
}
