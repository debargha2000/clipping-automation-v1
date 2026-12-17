import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getTraceContext } from './trace.js';

const BUS = new EventEmitter();
BUS.setMaxListeners(100);
const RECENT_EVENTS = [];
const RECENT_LIMIT = 60;

export function emitDomainEvent(type, payload = {}) {
  const evt = {
    id: crypto.randomUUID(),
    type: String(type || 'system:event'),
    ts: new Date().toISOString(),
    traceId: getTraceContext()?.traceId || null,
    payload,
  };
  RECENT_EVENTS.push(evt);
  if (RECENT_EVENTS.length > RECENT_LIMIT) RECENT_EVENTS.shift();
  BUS.emit('event', evt);
  BUS.emit(evt.type, evt);
  return evt;
}

export function subscribeDomainEvents(listener) {
  BUS.on('event', listener);
  return () => BUS.off('event', listener);
}

export function getRecentDomainEvents(limit = 30) {
  return RECENT_EVENTS.slice(-Math.max(1, Math.min(RECENT_LIMIT, limit)));
}
