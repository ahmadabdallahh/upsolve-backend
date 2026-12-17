type LogLevel = 'info' | 'warn' | 'error';

interface LogFields {
  requestId?: string;
  analysisId?: string;
  errorName?: string;
  errorCode?: string;
  signal?: string;
  statusCode?: number;
  durationMs?: number;
  port?: number;
  count?: number;
  authEvent?: string;
}

function write(level: LogLevel, event: string, fields: LogFields = {}): void {
  const record = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    event,
    ...fields,
  });
  console[level](record);
}

export const logger = {
  info: (event: string, fields?: LogFields) => write('info', event, fields),
  warn: (event: string, fields?: LogFields) => write('warn', event, fields),
  error: (event: string, fields?: LogFields) => write('error', event, fields),
};
