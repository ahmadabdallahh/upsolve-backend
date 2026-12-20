import { getTraceContext } from './tracing';

type LogLevel = 'info' | 'warn' | 'error';

export interface LogFields {
  requestId?: string;
  analysisId?: string;
  userId?: string;
  attempt?: number;
  errorName?: string;
  errorMessage?: string;
  errorStack?: string;
  errorCode?: string;
  pgCode?: string;
  sqlState?: string;
  signal?: string;
  statusCode?: number;
  durationMs?: number;
  route?: string;
  method?: string;
  port?: number;
  count?: number;
  authEvent?: string;
  traceId?: string;
  spanId?: string;
  configuredFromDomain?: string;
  smtpUserDomain?: string;
  selectedCount?: number;
  migration?: string;
}

const MAX_ERROR_MESSAGE_LENGTH = 500;
const MAX_ERROR_STACK_LENGTH = 2_000;

export function sanitizeLogText(value: string, maxLength = MAX_ERROR_MESSAGE_LENGTH): string {
  const redacted = value
    .replace(/(bearer\s+)[A-Za-z0-9._~+/-]+/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|token|password|secret|authorization)\s*[=:]\s*)[^\s&"',;}]+/gi, '$1[redacted]')
    .replace(/(https?:\/\/[^/\s:@]+:)[^@\s/]+@/gi, '$1[redacted]@')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  return redacted.length > maxLength ? `${redacted.slice(0, maxLength)}...` : redacted;
}

function sanitizeStack(stack: string): string {
  const cwd = process.cwd();
  const lines = stack.split('\n').slice(0, 10).map((line) => (
    cwd ? line.split(cwd).join('.') : line
  ));
  return sanitizeLogText(lines.join('\n'), MAX_ERROR_STACK_LENGTH);
}

export function errorLogFields(error: unknown): Pick<
  LogFields,
  'errorName' | 'errorMessage' | 'errorStack' | 'errorCode' | 'pgCode' | 'sqlState'
> {
  if (error instanceof Error) {
    const record = error as Error & { code?: unknown };
    const code = typeof record.code === 'string' ? record.code : undefined;
    const sqlState = code && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
    return {
      errorName: error.name,
      errorMessage: sanitizeLogText(error.message),
      ...(error.stack ? { errorStack: sanitizeStack(error.stack) } : {}),
      ...(code ? { errorCode: code } : {}),
      ...(sqlState ? { pgCode: sqlState, sqlState } : {}),
    };
  }
  if (typeof error === 'object' && error !== null) {
    const record = error as { name?: unknown; message?: unknown; code?: unknown; stack?: unknown };
    const name = typeof record.name === 'string' ? record.name : 'UnknownError';
    const code = typeof record.code === 'string' ? record.code : undefined;
    const sqlState = code && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
    return {
      errorName: name,
      ...(typeof record.message === 'string'
        ? { errorMessage: sanitizeLogText(record.message) }
        : {}),
      ...(typeof record.stack === 'string' ? { errorStack: sanitizeStack(record.stack) } : {}),
      ...(code ? { errorCode: code } : {}),
      ...(sqlState ? { pgCode: sqlState, sqlState } : {}),
    };
  }
  return { errorName: 'UnknownError' };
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
