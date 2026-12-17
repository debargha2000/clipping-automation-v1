import fs from 'node:fs';
import { getConfig } from '../config.js';
import {
  claimPublishTarget, findDuePublishTargets, getClipById, getPublishTarget, getPublishTemplate,
  getSocialAccount, getSocialSetting, recordPublishAttempt, recoverInterruptedPublishTargets,
  updatePublishTarget, updateSocialAccountStatus,
} from '../db/repositories.js';
import { computeFileSha256 } from '../infra/fs-cache.js';
import { emitDomainEvent } from '../infra/events.js';
import { runPluginHook } from '../plugins/manager.js';
import { getConnector } from './connectors/index.js';
import { isCancellationPending, isCancellationRetryBlocked, markPublishCancelled, settlePublishCancellation } from './cancel.js';
import { applyPublishResult, checkPublishApprovalFreshness } from './publish-outcome.js';
import { classifyProviderFailure } from './http-client.js';
import { refreshProviderAccessToken } from './oauth-providers.js';
import { canDispatchTargetNow } from './scheduler.js';
import { cleanupStagedObjectIfUnused, ensureClipStagedInObjectStore } from './upload.js';
import { getValidAccessToken, redactSecretText } from './vault.js';

const ACTIVE_TARGET_IDS = new Set();
const ACTIVE_PER_ACCOUNT = new Map();
let _tickTimer = null;
let _draining = false;

function perAccountConcurrencyCap(platform) {
  return platform === 'tiktok' ? 1 : 2;
}

function stopSocialScheduler() {
  if (_tickTimer) {
    clearInterval(_tickTimer);
    _tickTimer = null;
  }
}

export function startSocialScheduler(db) {
  stopSocialScheduler();
  recoverInterruptedPublishTargets(db);
  const cfg = getConfig().social;
  if (!cfg.enabled) return;
  _tickTimer = setInterval(() => {
    void processDuePublishTargets(db).catch(err => {
      console.error('[social-queue] Tick failed:', redactSecretText(err?.message || err));
    });
  }, cfg.tickMs);
  _tickTimer.unref?.();
}

export async function processDuePublishTargets(db, { now = new Date(), maxConcurrent = 3 } = {}) {
  if (_draining || getSocialSetting(db, 'global_paused', '0') === '1') return { dispatched: 0 };
  const due = findDuePublishTargets(db, now.toISOString(), 25);
  let dispatched = 0;
  const tasks = [];

  for (const target of due) {
    if (ACTIVE_TARGET_IDS.size >= maxConcurrent) break;
    if (ACTIVE_TARGET_IDS.has(target.id)) continue;
    const account = getSocialAccount(db, target.account_id);
    if (!account) continue;
    const acctActive = ACTIVE_PER_ACCOUNT.get(account.id) || 0;
    if (acctActive >= perAccountConcurrencyCap(account.platform)) continue;

    const gate = canDispatchTargetNow(db, target, account, now);
    if (!gate.ok) {
      const retryAt = gate.retryAt || new Date(now.getTime() + 60_000).toISOString();
      updatePublishTarget(db, target.id, { status: 'scheduled', scheduled_at: retryAt, next_retry_at: null, last_error_code: 'RATE_GOVERNOR', last_error: gate.reason });
      continue;
    }
    ACTIVE_TARGET_IDS.add(target.id);
    ACTIVE_PER_ACCOUNT.set(account.id, acctActive + 1);
    dispatched++;
    tasks.push(
      executePublishTarget(db, target.id)
        .catch(() => {})
        .finally(() => {
          ACTIVE_TARGET_IDS.delete(target.id);
          const cur = (ACTIVE_PER_ACCOUNT.get(account.id) || 1) - 1;
          if (cur <= 0) ACTIVE_PER_ACCOUNT.delete(account.id);
          else ACTIVE_PER_ACCOUNT.set(account.id, cur);
        })
    );
  }
  await Promise.allSettled(tasks);
  return { dispatched };
}

export async function executePublishTarget(db, targetId, { isCancelled = null } = {}) {
  const target = getPublishTarget(db, targetId);
  if (!target || target.status === 'published' || target.status === 'cancelled' || isCancellationRetryBlocked(target)) return target;
  const shouldCancel = () => Boolean(isCancelled?.()) || isCancellationPending(getPublishTarget(db, targetId));
  const account = getSocialAccount(db, target.account_id);
  const clip = getClipById(db, target.clip_id);
  const template = getPublishTemplate(db, target.account_id);
  if (!account || !clip) {
    return updatePublishTarget(db, targetId, { status: 'dead_letter', last_error: 'Missing clip or social account.' });
  }
  if (!clip.render_path || clip.render_status !== 'rendered' || !fs.existsSync(clip.render_path)) {
    return updatePublishTarget(db, targetId, { status: 'dead_letter', last_error: 'Clip has no intact rendered MP4 on disk.' });
  }
  const staleApproval = checkPublishApprovalFreshness(db, target, clip);
  if (staleApproval) return staleApproval;
  if (clip.render_checksum) {
    const actualHash = await computeFileSha256(clip.render_path);
    if (actualHash !== clip.render_checksum) {
      return updatePublishTarget(db, targetId, { status: 'dead_letter', last_error: 'Clip MP4 checksum mismatch; re-render before publishing.' });
    }
  }
  if (shouldCancel()) return markPublishCancelled(db, targetId, 'Cancelled before provider work began.');

  const now = new Date().toISOString();
  const leaseUntil = new Date(Date.now() + 10 * 60_000).toISOString();
  const deadlineAt = Date.now() + 9 * 60_000;
  const claimed = claimPublishTarget(db, targetId, now, leaseUntil);
  if (!claimed) return getPublishTarget(db, targetId);
  const nextAttempt = claimed.attempts;

  const cfg = getConfig().social;
  const connector = getConnector(target.platform);
  const persistOptions = opts => updatePublishTarget(db, targetId, { options_json: opts });
  const recordAttempt = att => recordPublishAttempt(db, { ...att, target_id: targetId, attempt_num: nextAttempt, provider_message: redactSecretText(att.provider_message || '') });

  let latestTarget = claimed;
  let deadlineTimer = null;
  try {
    const accessToken = await getValidAccessToken(db, account, (acc, rt) => refreshProviderAccessToken(acc, rt, cfg));
    if (shouldCancel()) throw new Error('Cancelled');

    // Pre-retry remote existence check prevents duplicate posts across restarts.
    if (typeof connector.verifyRemote === 'function' && (latestTarget.remote_id || latestTarget.options?.publish_id || latestTarget.options?.video_id || latestTarget.options?.container_id || latestTarget.options?.published_media_id)) {
      const preAt = new Date().toISOString();
      const existing = await connector.verifyRemote({ target: latestTarget, account, accessToken }).catch(() => ({ exists: false }));
      if (existing.uncertain) {
        return updatePublishTarget(db, targetId, {
          status: 'paused', locked_until: null, last_error_code: 'RECONCILIATION_REQUIRED',
          last_error: 'The provider may have accepted this post, but its remote state could not be verified. Check the account before retrying.',
        });
      }
      if (existing.failed) throw new Error(existing.error || 'Provider rejected upload during remote verification.');
      if (existing.containerExpired && latestTarget.options?.container_id) {
        const nextOpts = { ...latestTarget.options };
        delete nextOpts.container_id;
        latestTarget = updatePublishTarget(db, targetId, { options_json: nextOpts });
      }
      if (existing.exists && existing.published !== false) {
        recordAttempt({ phase: 'verify', started_at: preAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'deduped', container_id: existing.remoteId });
        latestTarget = updatePublishTarget(db, targetId, {
          status: 'published',
          published_at: new Date().toISOString(),
          remote_id: existing.remoteId || latestTarget.remote_id,
          permalink: existing.permalink || latestTarget.permalink,
          locked_until: null,
          last_error: null,
          last_error_code: null,
        });
        updateSocialAccountStatus(db, account.id, { status: account.status, last_error: null, last_used_at: latestTarget.published_at });
        return latestTarget;
      }
    }

    let stagedMediaUrl = latestTarget.public_media_url || null;
    const needsPublicUrl = ['instagram', 'threads'].includes(target.platform)
      || (target.platform === 'facebook' && Boolean(cfg.s3.endpoint))
      || (target.platform === 'tiktok' && cfg.tiktok.transferMode === 'PULL_FROM_URL');
    if (needsPublicUrl) {
      const stageAt = new Date().toISOString();
      const staged = await ensureClipStagedInObjectStore(db, latestTarget, clip.render_path);
      stagedMediaUrl = staged.publicUrl;
      latestTarget = getPublishTarget(db, targetId);
      recordAttempt({ phase: 'upload_stage', started_at: stageAt, finished_at: new Date().toISOString(), http_status: 200, outcome: 'ok' });
    }
    if (shouldCancel()) throw new Error('Cancelled');

    const hookCtx = await runPluginHook('pre_publish', { target: latestTarget, account, clip, stagedMediaUrl, template });
    const publishPromise = connector.uploadAndPublish({
      target: hookCtx.target || latestTarget, clipPath: clip.render_path, account, template: hookCtx.template || template, accessToken, stagedMediaUrl: hookCtx.stagedMediaUrl ?? stagedMediaUrl,
      persistOptions, recordAttempt, isCancelled: () => shouldCancel() || Date.now() > deadlineAt, deadlineAt,
    });
    const deadlinePromise = new Promise((_, rej) => {
      deadlineTimer = setTimeout(() => rej(Object.assign(new Error('Publish attempt exceeded 9m deadline before lease expiry'), { httpStatus: 408, outcome: 'transient_error' })), Math.max(1000, deadlineAt - Date.now()));
      deadlineTimer.unref?.();
    });
    const res = await Promise.race([publishPromise, deadlinePromise]);

    const publishedAt = new Date().toISOString();
    latestTarget = applyPublishResult(db, { targetId, account, result: res, publishedAt });
    emitDomainEvent('publish:published', { target_id: targetId, clip_id: target.clip_id, platform: target.platform, remote_id: latestTarget?.remote_id });
    return latestTarget;
  } catch (err) {
    const cleanErr = redactSecretText(err?.message || 'Publish failed');
    const cancelled = settlePublishCancellation(db, targetId, err);
    if (cancelled) {
      latestTarget = cancelled;
      return latestTarget;
    }
    if (isCancelled?.()) return markPublishCancelled(db, targetId, 'Cancelled at a safe checkpoint before the next provider action.');
    const outcome = err?.outcome || classifyProviderFailure(err?.httpStatus || 0, err?.providerCode, cleanErr);
    recordAttempt({
      phase: 'publish',
      finished_at: new Date().toISOString(),
      http_status: err?.httpStatus ?? null,
      provider_code: err?.providerCode || null,
      provider_message: cleanErr.slice(0, 320),
      outcome: outcome === 'container_expired' || outcome === 'auth_error' ? 'transient_error' : (outcome === 'permanent_error' ? 'permanent_error' : outcome),
    });

    if (outcome === 'auth_error') {
      updateSocialAccountStatus(db, account.id, { status: 'reauth_required', last_error: cleanErr.slice(0, 240) });
      return updatePublishTarget(db, targetId, { status: 'paused', locked_until: null, last_error_code: err?.providerCode || 'AUTH', last_error: cleanErr.slice(0, 320) });
    }
    const exhausted = outcome === 'permanent_error' || nextAttempt >= Number(target.max_attempts || 5);
    if (exhausted && outcome !== 'rate_limited') {
      emitDomainEvent('publish:failed', { target_id: targetId, clip_id: target.clip_id, platform: target.platform, outcome, error: cleanErr.slice(0, 200) });
      return updatePublishTarget(db, targetId, { status: 'dead_letter', locked_until: null, last_error_code: err?.providerCode || String(err?.httpStatus || 'ERR'), last_error: cleanErr.slice(0, 320) });
    }

    const baseDelaySec = outcome === 'rate_limited'
      ? Math.max(err?.retryAfterSec || 300, 120)
      : Math.min(3600, 30 * (2 ** Math.max(0, nextAttempt - 1)));
    const jitterMs = Math.floor(Math.random() * 15_000);
    const nextRetryAt = new Date(Date.now() + baseDelaySec * 1000 + jitterMs).toISOString();
    latestTarget = updatePublishTarget(db, targetId, {
      status: 'failed',
      attempts: outcome === 'rate_limited' ? Math.max(0, nextAttempt - 1) : nextAttempt,
      next_retry_at: nextRetryAt,
      locked_until: null,
      last_error_code: err?.providerCode || String(err?.httpStatus || 'ERR'),
      last_error: cleanErr.slice(0, 320),
    });
    return latestTarget;
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    const refreshed = getPublishTarget(db, targetId);
    if (refreshed && (['published', 'dead_letter', 'cancelled'].includes(refreshed.status) || refreshed.last_error_code === 'REMOTE_UNPUBLISHED')) {
      await cleanupStagedObjectIfUnused(db, refreshed).catch(() => {});
    }
  }
}

export async function drainSocialQueueForShutdown() {
  _draining = true;
  stopSocialScheduler();
  const start = Date.now();
  while (ACTIVE_TARGET_IDS.size > 0 && Date.now() - start < 2500) {
    await new Promise(r => setTimeout(r, 100));
  }
  _draining = false;
}
