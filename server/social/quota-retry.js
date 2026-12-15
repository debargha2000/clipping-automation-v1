const ACTIVE_STATES = "('uploading', 'processing_remote', 'verifying', 'published')";

function toWindowExpiry(value) {
  const stamp = Date.parse(value || '');
  return Number.isFinite(stamp) ? stamp + 86_400_000 : null;
}

export function rollingQuotaRetryAt(db, { accountId, now = new Date(), phase = null }) {
  const cutoff = new Date(now.getTime() - 86_400_000).toISOString();
  let row;
  if (phase === 'init') {
    row = db.prepare(`
      SELECT MIN(pa.started_at) AS first_at FROM publish_attempts pa
      JOIN publish_targets pt ON pt.id = pa.target_id
      WHERE pt.account_id = ? AND pa.phase = 'init' AND pa.started_at >= ?
    `).get(accountId, cutoff);
  } else {
    row = db.prepare(`
      SELECT MIN(COALESCE(published_at, updated_at)) AS first_at FROM publish_targets
      WHERE account_id = ?
        AND status IN ${ACTIVE_STATES}
        AND COALESCE(published_at, updated_at) >= ?
    `).get(accountId, cutoff);
  }
  const retryAt = toWindowExpiry(row?.first_at);
  return new Date(retryAt && retryAt > now.getTime() ? retryAt : now.getTime() + 3_600_000).toISOString();
}
