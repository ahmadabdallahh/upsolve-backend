import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

export const TRACEPARENT_VERSION = '00';

export interface TraceContext {
  traceId: string;
  spanId: string;
  traceFlags: string;
}

export interface ParsedTraceparent {
  traceId: string;
  parentSpanId: string;
  traceFlags: string;
}

const TRACEPARENT_PATTERN = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const storage = new AsyncLocalStorage<TraceContext>();

export function parseTraceparent(value: string | undefined): ParsedTraceparent | undefined {
  if (!value) return undefined;
  const match = TRACEPARENT_PATTERN.exec(value.trim());
  if (!match) return undefined;
  const [, version, traceId, parentSpanId, traceFlags] = match;
  if (version !== TRACEPARENT_VERSION) return undefined;
  if (!traceId || !parentSpanId || !traceFlags) return undefined;
  if (/^0+$/.test(traceId) || /^0+$/.test(parentSpanId)) return undefined;
  return { traceId, parentSpanId, traceFlags };
}

export function generateTraceId(): string {
  return randomBytes(16).toString('hex');
}

export function generateSpanId(): string {
  return randomBytes(8).toString('hex');
}

export function formatTraceparent(context: TraceContext): string {
  return `${TRACEPARENT_VERSION}-${context.traceId}-${context.spanId}-${context.traceFlags}`;
}

export function getTraceContext(): TraceContext | undefined {
  return storage.getStore();
}

export function runWithTraceContext<T>(context: TraceContext, callback: () => T): T {
  return storage.run(context, callback);
}

export function getTraceHeaders(): Record<string, string> {
  const context = getTraceContext();
  return context ? { traceparent: formatTraceparent(context) } : {};
}
