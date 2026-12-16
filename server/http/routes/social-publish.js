import { getConfig } from '../../config.js';
import {
  getClipById,
  getPublishTarget,
  insertPublishTargetsBatch,
  listPublishAttempts,
  listPublishTargets,
  listSocialAccounts,
  updatePublishTarget,
} from '../../db/repositories.js';
import { recordPublishTargetMetrics, syncPublishedTargetMetrics } from '../../social/feedback.js';
import { processDuePublishTargets } from '../../social/queue.js';
import { planBatchFanout } from '../../social/scheduler.js';
import { isCancellationRetryBlocked, requestPublishCancellation } from '../../social/cancel.js';
import { hashNormalizedText, resolveSafePrivacy, computeClipRevisionHash } from '../../social/templates.js';
import { cleanupStagedObjectIfUnused } from '../../social/upload.js';
import { BadRequestError, isHttpError, NotFoundError } from '../errors.js';
import { readJsonBody, sendJson } from '../io.js';
import { requireJobBundle, requireUuid } from '../validators.js';

function parseOptionalNum(val, name, { min = 0, max = Number.MAX_SAFE_INTEGER, int = false } = {}) {
  if (val == null || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max || (int && !Number.isInteger(n))) {
    throw new BadRequestError(`${name} must be a valid number between ${min} and ${max}.`);
  }
  return n;
}

export async function handlePublishRoutes({ req, res, reqUrl, pathname, db, disableWorker }) {
  const planMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/publish-plan$/);
  if (planMatch && req.method === 'POST') {
    const jobId = requireUuid(planMatch[1]);
    const bundle = requireJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
    const body = await readJsonBody(req);
    const clipIdSet = Array.isArray(body.clip_ids) && body.clip_ids.length > 0 ? new Set(body.clip_ids.map(String)) : null;
    const acctIdSet = Array.isArray(body.account_ids) && body.account_ids.length > 0 ? new Set(body.account_ids.map(String)) : null;

    const clips = clipIdSet ? bundle.clips.filter(c => clipIdSet.has(c.id)) : bundle.clips;
    const allAccts = listSocialAccounts(db);
    const accounts = acctIdSet ? allAccts.filter(a => acctIdSet.has(a.id)) : allAccts;
    const allowPublic = body.allow_public === true && !getConfig().social.privacyLock;

    const plan = planBatchFanout(db, {
      job: bundle.job,
      clips,
      accounts,
      matrix: body.matrix || null,
      startAt: body.start_at || null,
      allowPublic,
    });
    sendJson(res, 200, { ok: true, ...plan });
    return true;
  }

  const pubMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/publish$/);
  if (pubMatch && req.method === 'POST') {
    const jobId = requireUuid(pubMatch[1]);
    const bundle = requireJobBundle(db, jobId, { includeTranscript: false, includeRuns: false });
    const body = await readJsonBody(req);
    const cfg = getConfig().social;
    const allowPublic = body.allow_public === true && !cfg.privacyLock;
    const acctMap = new Map(listSocialAccounts(db).map(a => [a.id, a]));

    let rawTargets = Array.isArray(body.targets) ? body.targets : null;
    if (!rawTargets) {
      const clipIdSet = Array.isArray(body.clip_ids) && body.clip_ids.length > 0 ? new Set(body.clip_ids.map(String)) : null;
      const acctIdSet = Array.isArray(body.account_ids) && body.account_ids.length > 0 ? new Set(body.account_ids.map(String)) : null;
      rawTargets = planBatchFanout(db, {
        job: bundle.job,
        clips: clipIdSet ? bundle.clips.filter(c => clipIdSet.has(c.id)) : bundle.clips,
        accounts: acctIdSet ? [...acctMap.values()].filter(a => acctIdSet.has(a.id)) : [...acctMap.values()],
        matrix: body.matrix || null,
        startAt: body.start_at || null,
        allowPublic,
      }).planned;
    }

    const validated = [];
    const seenCaptionPerClip = new Map();
    for (const item of rawTargets) {
      const clipId = requireUuid(item.clip_id, 'Invalid clip_id');
      const accountId = requireUuid(item.account_id, 'Invalid account_id');
      const clip = getClipById(db, clipId);
      const acct = acctMap.get(accountId);
      if (!clip || clip.job_id !== jobId) throw new BadRequestError(`Clip ${clipId} does not belong to job ${jobId}.`);
      if (clip.render_status !== 'rendered' || !clip.render_path) throw new BadRequestError(`Clip "${clip.hook}" must be rendered before publishing.`);
      if (!acct || acct.status !== 'active') throw new BadRequestError(`Account ${accountId} is missing or not active.`);

      const caption = String(item.rendered_caption || clip.caption || clip.hook || '').trim();
      const capHash = hashNormalizedText(caption);
      const usedSet = seenCaptionPerClip.get(clipId) || new Set();
      if (usedSet.has(capHash)) {
        throw new BadRequestError(`Duplicate caption detected across accounts for clip "${clip.hook}". Variant generation must differ.`);
      }
      usedSet.add(capHash);
      seenCaptionPerClip.set(clipId, usedSet);

      let safePriv;
      try {
        safePriv = resolveSafePrivacy({
          platform: acct.platform,
          requestedPrivacy: item.options?.privacy || acct.template?.privacy,
          capabilities: acct.capabilities,
          privacyLock: cfg.privacyLock,
          allowPublic,
        });
      } catch (err) {
        throw new BadRequestError(err.message);
      }

      validated.push({
        job_id: jobId,
        clip_id: clipId,
        account_id: accountId,
        platform: acct.platform,
        priority_tier: [1, 2, 3].includes(Number(item.priority_tier)) ? Number(item.priority_tier) : 2,
        rendered_title: String(item.rendered_title || clip.hook || '').slice(0, 150),
        rendered_caption: caption.slice(0, 5000),
        caption_hash: capHash,
        clip_revision_hash: computeClipRevisionHash(clip),
        scheduled_at: item.scheduled_at || new Date().toISOString(),
        options: { ...(item.options || {}), privacy: safePriv },
      });
    }

    if (validated.length === 0) throw new BadRequestError('No eligible rendered clip targets to queue.');
    const created = insertPublishTargetsBatch(db, validated);
    if (!disableWorker && cfg.enabled) void processDuePublishTargets(db);
    sendJson(res, 201, { ok: true, count: created.length, targets: created });
    return true;
  }

  if (pathname === '/api/publish/targets' && req.method === 'GET') {
    const targets = listPublishTargets(db, {
      jobId: reqUrl.searchParams.get('job_id') || null,
      accountId: reqUrl.searchParams.get('account_id') || null,
      status: reqUrl.searchParams.get('status') || null,
      limit: reqUrl.searchParams.get('limit') || 200,
    });
    sendJson(res, 200, { targets });
    return true;
  }

  const tgtMatch = pathname.match(/^\/api\/publish\/targets\/([^/]+)$/);
  if (tgtMatch && req.method === 'GET') {
    const id = requireUuid(tgtMatch[1], 'Invalid target id');
    const target = getPublishTarget(db, id);
    if (!target) throw new NotFoundError('Publish target not found');
    const attempts = listPublishAttempts(db, id);
    const metrics = db.prepare('SELECT * FROM publish_metrics WHERE target_id = ? ORDER BY captured_at DESC').all(id);
    sendJson(res, 200, { target, attempts, metrics });
    return true;
  }

  const retryMatch = pathname.match(/^\/api\/publish\/targets\/([^/]+)\/retry$/);
  if (retryMatch && req.method === 'POST') {
    const id = requireUuid(retryMatch[1], 'Invalid target id');
    const target = getPublishTarget(db, id);
    if (!target) throw new NotFoundError('Publish target not found');
    if (target.status === 'published') {
      sendJson(res, 200, { ok: true, target, note: 'Already published.' });
      return true;
    }
    if (isCancellationRetryBlocked(target)) {
      throw new BadRequestError('This target has a pending or uncertain cancellation. Verify provider status before retrying.');
    }
    const retryPatch = {
      status: 'scheduled',
      scheduled_at: new Date().toISOString(),
      next_retry_at: null,
      locked_until: null,
    };
    if (target.last_error_code === 'REMOTE_UNPUBLISHED') {
      const options = { ...target.options };
      delete options.privacy;
      delete options.finish_attempted;
      delete options.finish_completed;
      delete options.requested_video_state;
      retryPatch.options_json = options;
    }
    const updated = updatePublishTarget(db, id, retryPatch);
    if (!disableWorker && getConfig().social.enabled) void processDuePublishTargets(db);
    sendJson(res, 200, { ok: true, target: updated });
    return true;
  }

  const cancelMatch = pathname.match(/^\/api\/publish\/targets\/([^/]+)\/cancel$/);
  if (cancelMatch && req.method === 'POST') {
    const id = requireUuid(cancelMatch[1], 'Invalid target id');
    const target = getPublishTarget(db, id);
    if (!target) throw new NotFoundError('Publish target not found');
    if (target.status === 'published') throw new BadRequestError('Published target cannot be cancelled.');
    const cancellation = requestPublishCancellation(db, target);
    if (!cancellation.inFlight) await cleanupStagedObjectIfUnused(db, cancellation.target).catch(() => {});
    sendJson(res, cancellation.inFlight ? 202 : 200, {
      ok: true,
      target: cancellation.target,
      note: cancellation.inFlight
        ? 'Cancellation requested. The provider operation may already be in flight; verify final status before retrying.'
        : 'Cancelled before provider work began.',
    });
    return true;
  }

  if (pathname === '/api/publish/metrics' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const targetId = requireUuid(body.target_id, 'target_id is required');
    const views = parseOptionalNum(body.views, 'views', { int: true });
    const likes = parseOptionalNum(body.likes, 'likes', { int: true });
    const comments = parseOptionalNum(body.comments, 'comments', { int: true });
    const shares = parseOptionalNum(body.shares, 'shares', { int: true });
    const retention_pct = parseOptionalNum(body.retention_pct, 'retention_pct', { max: 100 });
    const ctr_pct = parseOptionalNum(body.ctr_pct, 'ctr_pct', { max: 100 });
    const viewer_rating = parseOptionalNum(body.viewer_rating, 'viewer_rating', { min: 1, max: 5, int: true });
    try {
      const out = recordPublishTargetMetrics(db, {
        targetId, views, likes, comments, shares, retention_pct, ctr_pct, viewer_rating, source: 'manual',
      });
      sendJson(res, 201, { ok: true, ...out });
    } catch (err) {
      if (isHttpError(err)) throw err;
      throw new NotFoundError(err?.message || 'Target not found');
    }
    return true;
  }

  if (pathname === '/api/publish/sync-metrics' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const targetId = body.target_id ? requireUuid(body.target_id, 'Invalid target_id') : null;
    const out = await syncPublishedTargetMetrics(db, { targetId });
    sendJson(res, 200, { ok: true, ...out });
    return true;
  }

  return false;
}
