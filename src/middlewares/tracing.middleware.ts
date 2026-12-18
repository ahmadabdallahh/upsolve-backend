import type { RequestHandler } from 'express';
import {
  formatTraceparent,
  generateSpanId,
  generateTraceId,
  parseTraceparent,
  runWithTraceContext,
} from '../utils/tracing';

export const tracingMiddleware: RequestHandler = (request, response, next) => {
  const header = request.headers.traceparent;
  const incoming = parseTraceparent(Array.isArray(header) ? header[0] : header);
  const context = {
    traceId: incoming?.traceId ?? generateTraceId(),
    spanId: generateSpanId(),
    traceFlags: incoming?.traceFlags ?? '01',
  };
  response.setHeader('traceparent', formatTraceparent(context));
  response.setHeader('X-Trace-Id', context.traceId);
  runWithTraceContext(context, () => next());
};
