import { getTraceContext } from './tracing';

type LogLevel = 'info' | 'warn' | 'error';

interface LogFields {
  requestId?: string;
  analysisId?: string;
  userId?: string;
  attempt?: number;
  errorName?: string;
  errorCode?: string;
  signal?: string;
  statusCode?: number;
  durationMs?: number;
  port?: number;
  count?: number;
  authEvent?: string;
  traceId?: string;
  spanId?: string;
  configuredFromDomain?: string;
  smtpUserDomain?: string;
  selectedCount?: number;
}

function write(level: LogLevel, event: string, fields: LogFields = {}): void {
  const trace = getTraceContext();
  const record = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    event,
    ...(trace ? { traceId: trace.traceId, spanId: trace.spanId } : {}),
    ...fields,
  });
  console[level](record);
}

export const logger = {
  info: (event: string, fields?: LogFields) => write('info', event, fields),
  warn: (event: string, fields?: LogFields) => write('warn', event, fields),
  error: (event: string, fields?: LogFields) => write('error', event, fields),
};
