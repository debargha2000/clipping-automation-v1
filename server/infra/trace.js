import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';

const TRACE_STORE = new AsyncLocalStorage();
const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;
const SPAN_BUFFER = [];
const MAX_SPANS = 100;

export function recordTraceSpan({ name, statusCode = 200, durationMs = 0, attributes = {} } = {}) {
  const ctx = getTraceContext();
  if (!ctx?.traceId) return null;
  const endNs = BigInt(Date.now()) * 1_000_000n;
  const startNs = endNs - BigInt(Math.max(0, Math.round(durationMs)) * 1_000_000);
  const span = {
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    parentSpanId: ctx.parentSpanId || undefined,
    name: String(name || 'http.request'),
    startTimeUnixNano: startNs.toString(),
    endTimeUnixNano: endNs.toString(),
    status: { code: statusCode >= 500 ? 2 : 1 },
    attributes: Object.entries(attributes || {}).map(([key, v]) => ({ key, value: { stringValue: String(v) } })),
  };
  SPAN_BUFFER.push(span);
  if (SPAN_BUFFER.length > MAX_SPANS) SPAN_BUFFER.shift();
  return span;
}

function getRecentSpans(limit = 50) {
  return SPAN_BUFFER.slice(-Math.max(1, Math.min(MAX_SPANS, limit)));
}

export function formatOtlpTraces(limit = 50) {
  return {
    resourceSpans: [{
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'clipsmith' } }] },
      scopeSpans: [{ scope: { name: 'clipsmith.http', version: '3.5.0' }, spans: getRecentSpans(limit) }],
    }],
  };
}

function parseTraceparent(header) {
  const m = TRACEPARENT_RE.exec(String(header || '').trim());
  if (!m) return null;
  if (/^0+$/.test(m[1]) || /^0+$/.test(m[2])) return null;
  return { traceId: m[1].toLowerCase(), parentSpanId: m[2].toLowerCase(), flags: m[3].toLowerCase() };
}

export function createTraceContext({ incomingTraceparent = null, tracestate = null } = {}) {
  const parsed = parseTraceparent(incomingTraceparent);
  return {
    traceId: parsed ? parsed.traceId : crypto.randomBytes(16).toString('hex'),
    spanId: crypto.randomBytes(8).toString('hex'),
    parentSpanId: parsed ? parsed.parentSpanId : null,
    flags: parsed ? parsed.flags : '01',
    tracestate: tracestate ? String(tracestate).slice(0, 512) : null,
  };
}

export function formatTraceparent(ctx = TRACE_STORE.getStore()) {
  if (!ctx?.traceId || !ctx?.spanId) return null;
  return `00-${ctx.traceId}-${ctx.spanId}-${ctx.flags || '01'}`;
}

export function getTraceContext() {
  return TRACE_STORE.getStore() || null;
}

export function withTraceContext(ctx, fn) {
  return TRACE_STORE.run(ctx || createTraceContext(), fn);
}

export function outboundTraceHeaders() {
  const ctx = getTraceContext();
  const tp = formatTraceparent(ctx);
  if (!tp) return {};
  return {
    traceparent: tp,
    ...(ctx.tracestate ? { tracestate: ctx.tracestate } : {}),
  };
}
