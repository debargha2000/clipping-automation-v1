import { redactSecretText } from '../social/vault.js';
import { getTraceContext } from './trace.js';

const LEVELS = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };

function currentLevel() {
  const raw = String(process.env.CLIPSMITH_LOG_LEVEL || 'info').trim().toLowerCase();
  return raw in LEVELS ? LEVELS[raw] : LEVELS.info;
}

const SENSITIVE_META_KEY = /(?:token|secret|password|authorization|api_key|cookie|credential)/i;

function sanitizeMeta(meta) {
  if (!meta || typeof meta !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    if (v === undefined) continue;
    if (SENSITIVE_META_KEY.test(k) && typeof v === 'string') out[k] = '[REDACTED]';
    else if (typeof v === 'string') out[k] = redactSecretText(v);
    else if (v instanceof Error) out[k] = { message: redactSecretText(v.message), code: v.code || undefined };
    else out[k] = v;
  }
  return out;
}

function emit(levelName, component, message, meta = null) {
  if (LEVELS[levelName] > currentLevel()) return;
  const trace = getTraceContext();
  const cleanMsg = redactSecretText(message);
  const cleanMeta = sanitizeMeta(meta);
  const format = String(process.env.CLIPSMITH_LOG_FORMAT || 'pretty').trim().toLowerCase();
  const payload = {
    ts: new Date().toISOString(),
    level: levelName,
    component,
    ...(trace?.traceId ? { trace_id: trace.traceId, span_id: trace.spanId } : {}),
    msg: cleanMsg,
    ...cleanMeta,
  };
  const line = format === 'json'
    ? JSON.stringify(payload)
    : `[${component}]${trace?.traceId ? ` [trace=${trace.traceId.slice(0, 8)}]` : ''} ${cleanMsg}${Object.keys(cleanMeta).length ? ` ${JSON.stringify(cleanMeta)}` : ''}`;
  if (process.env.CLIPSMITH_LOG_STDERR === '1' || levelName === 'error') console.error(line);
  else if (levelName === 'warn') console.warn(line);
  else console.log(line);
}

export const logger = {
  error: (comp, msg, meta) => emit('error', comp, msg, meta),
  warn: (comp, msg, meta) => emit('warn', comp, msg, meta),
  info: (comp, msg, meta) => emit('info', comp, msg, meta),
  debug: (comp, msg, meta) => emit('debug', comp, msg, meta),
};
