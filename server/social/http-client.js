import { redactSecretText } from './vault.js';

export function parseProviderErrorBody(text) {
  try {
    const j = JSON.parse(text);
    const metaErr = j?.error;
    if (metaErr && typeof metaErr === 'object') {
      return {
        code: String(metaErr.code ?? metaErr.subcode ?? metaErr.status ?? ''),
        message: metaErr.message || j.error_description || text,
      };
    }
    if (j?.error?.message) return { code: String(j.error.code || ''), message: j.error.message };
    if (j?.error) return { code: String(j.error), message: j.error_description || j.message || text };
  } catch {}
  return { code: '', message: text };
}

export function classifyProviderFailure(status, providerCode, message = '') {
  const codeStr = String(providerCode || '').toLowerCase();
  const msg = String(message || '').toLowerCase();
  if (status === 429 || ['4', '17', '32', '613', 'rate_limit_exceeded', 'quotaexceeded', 'uploadlimitexceeded'].includes(codeStr) || /rate limit|too many requests|quota|limit reached/.test(msg)) {
    return 'rate_limited';
  }
  if (/expired/.test(msg) && /container|creation_id/.test(msg)) {
    return 'container_expired';
  }
  if (status === 401 || ['190', '102', 'invalid_grant', 'access_token_invalid', 'token_expired', 'unauthorized'].includes(codeStr) || /invalid oauth|token.*expired|unauthorized/.test(msg)) {
    return 'auth_error';
  }
  if ((status >= 500 && status < 600) || [408, 409, 423, 425, 0].includes(status)
    || (status === 404 && /not ready|processing|not found|does not exist/i.test(msg))
    || /etimedout|econnreset|socket hang up|temporarily unavailable|internal error/i.test(msg)) {
    return 'transient_error';
  }
  if (status >= 400 && status < 500) {
    return 'permanent_error';
  }
  return 'transient_error';
}

export class ProviderHttpError extends Error {
  constructor(message, { status = 0, providerCode = null, retryAfterSec = null, outcome = null } = {}) {
    super(redactSecretText(message));
    this.httpStatus = status;
    this.providerCode = providerCode ? String(providerCode) : null;
    this.retryAfterSec = retryAfterSec;
    this.outcome = outcome || classifyProviderFailure(status, providerCode, message);
  }
}

export async function socialFetchJson(url, options = {}) {
  const remaining = options.deadlineAt ? Math.max(1000, options.deadlineAt - Date.now()) : Infinity;
  const timeoutMs = Math.min(options.timeoutMs || 30_000, remaining);
  let res;
  let text = '';
  try {
    res = await fetch(url, { ...options, signal: options.signal || AbortSignal.timeout(timeoutMs) });
    text = await res.text();
  } catch (err) {
    throw new ProviderHttpError(err?.message || 'Network request failed', { status: 0, outcome: 'transient_error' });
  }
  const retryAfterRaw = res.headers.get('retry-after');
  const retryAfterSec = retryAfterRaw && Number.isFinite(Number(retryAfterRaw)) ? Math.max(1, Number(retryAfterRaw)) : null;

  if (!res.ok) {
    const parsed = parseProviderErrorBody(text);
    throw new ProviderHttpError(parsed.message || `HTTP ${res.status}`, {
      status: res.status,
      providerCode: parsed.code || String(res.status),
      retryAfterSec,
    });
  }
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

export function pickMetricCount(val) {
  if (val == null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
}
