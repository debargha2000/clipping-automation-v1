import { getPublishTarget, updatePublishTarget } from '../db/repositories.js';

const ACTIVE_STATES = new Set(['uploading', 'processing_remote', 'verifying']);
export const CANCEL_REQUEST_CODE = 'CANCEL_REQUESTED';
export const RECONCILIATION_REQUIRED_CODE = 'RECONCILIATION_REQUIRED';

export function isCancellationPending(target) {
  return target?.status === 'paused' && target.last_error_code === CANCEL_REQUEST_CODE;
}

export function isCancellationRetryBlocked(target) {
  return target?.status === 'paused'
    && [CANCEL_REQUEST_CODE, RECONCILIATION_REQUIRED_CODE].includes(target.last_error_code);
}

export function markPublishCancelled(db, targetId, message) {
  return updatePublishTarget(db, targetId, {
    status: 'cancelled',
    locked_until: null,
    last_error_code: 'CANCELLED',
    last_error: message,
  });
}

export function requestPublishCancellation(db, target) {
  if (target.status === 'cancelled') return { target, inFlight: false };
  if (ACTIVE_STATES.has(target.status) || isCancellationPending(target)) {
    return {
      target: updatePublishTarget(db, target.id, {
        status: 'paused',
        last_error_code: CANCEL_REQUEST_CODE,
        last_error: 'Cancellation requested; the active provider operation will stop at its next safe checkpoint.',
      }),
      inFlight: true,
    };
  }
  return {
    target: updatePublishTarget(db, target.id, {
      status: 'cancelled',
      locked_until: null,
      last_error_code: 'CANCELLED',
      last_error: 'Cancelled before provider work began.',
    }),
    inFlight: false,
  };
}

export function settlePublishCancellation(db, targetId, error) {
  const target = getPublishTarget(db, targetId);
  if (!isCancellationPending(target)) return null;
  if (error?.message === 'Cancelled') {
    return updatePublishTarget(db, targetId, {
      status: 'cancelled',
      locked_until: null,
      last_error_code: 'CANCELLED',
      last_error: 'Cancelled at a safe checkpoint before the next provider action.',
    });
  }
  return updatePublishTarget(db, targetId, {
    status: 'paused',
    locked_until: null,
    last_error_code: RECONCILIATION_REQUIRED_CODE,
    last_error: 'Cancellation arrived during a provider request. Verify remote status before retrying.',
  });
}
