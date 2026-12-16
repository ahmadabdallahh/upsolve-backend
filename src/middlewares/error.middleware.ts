import type { ErrorRequestHandler } from 'express';
import { HttpError } from '../utils/http-error';
import { logger } from '../utils/logger';

function getParserError(error: unknown): HttpError | undefined {
  if (typeof error !== 'object' || error === null || !('type' in error)) {
    return undefined;
  }

  if (error.type === 'entity.parse.failed') {
    return new HttpError(400, 'BAD_REQUEST', 'Request body must contain valid JSON.');
  }

  if (error.type === 'entity.too.large') {
    return new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }

  return undefined;
}

export const errorMiddleware: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  const knownError = error instanceof HttpError ? error : getParserError(error);
  const status = knownError?.status ?? 500;
  const code = knownError?.code ?? 'INTERNAL_ERROR';
  const message = status < 500 ? knownError?.message ?? 'Request failed.' : 'An unexpected error occurred.';

  if (status >= 500) {
    const errorName = error instanceof Error ? error.name : 'UnknownError';
    logger.error('http.request_failed', { requestId: req.requestId, errorName, statusCode: status });
  }

  const body = knownError?.details === undefined
    ? { code, message }
    : { code, message, details: knownError.details };
  res.status(status).json({ error: body });
};
