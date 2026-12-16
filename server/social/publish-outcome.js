import { getPublishTarget, updatePublishTarget, updateSocialAccountStatus } from '../db/repositories.js';
import { isCancellationPending } from './cancel.js';
import { computeClipRevisionHash } from './templates.js';

export function checkPublishApprovalFreshness(db, target, clip) {
  if (!clip) return null;
  if (clip.status === 'rejected') {
    return updatePublishTarget(db, target.id, {
      status: 'paused', locked_until: null, last_error_code: 'APPROVAL_STALE',
      last_error: 'Clip was rejected after scheduling; re-approve and retry before publishing.',
    });
  }
  if (target.clip_revision_hash && computeClipRevisionHash(clip) !== target.clip_revision_hash) {
    return updatePublishTarget(db, target.id, {
      status: 'paused', locked_until: null, last_error_code: 'APPROVAL_STALE',
      last_error: 'Clip trim, captions, framing, or rendered file changed after scheduling; review and retry.',
    });
  }
  return null;
}

export function applyPublishResult(db, { targetId, account, result, publishedAt }) {
  const status = result.status || 'published';
  const cancellationPending = isCancellationPending(getPublishTarget(db, targetId));
  const cancelTooLate = cancellationPending && status === 'published';
  const cancelledUnpublished = cancellationPending && status === 'paused';
  const finalStatus = cancelledUnpublished ? 'cancelled' : status;
  const target = updatePublishTarget(db, targetId, {
    status: finalStatus,
    published_at: finalStatus === 'published' ? publishedAt : null,
    remote_id: result.remoteId,
    permalink: result.permalink || null,
    locked_until: null,
    last_error: cancelTooLate
      ? 'Cancellation arrived after the provider completed the post; the post is published.'
      : cancelledUnpublished
        ? 'Cancellation arrived after the provider finalized an unpublished remote object; it was not made public.'
      : (result.lastError || null),
    last_error_code: cancelTooLate || cancelledUnpublished ? 'CANCEL_TOO_LATE' : (result.lastErrorCode || null),
  });
  if (finalStatus === 'published') {
    updateSocialAccountStatus(db, account.id, { status: 'active', last_error: null, last_used_at: publishedAt });
  }
  return target;
}
