import type { ErrorRequestHandler } from 'express';
import { HttpError } from '../utils/http-error';
import { logger } from '../utils/logger';

interface ParserErrorShape {
  type?: unknown;
  status?: unknown;
  statusCode?: unknown;
  expose?: unknown;
}

function asParserError(error: unknown): ParserErrorShape | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  return error as ParserErrorShape;
}

function parserStatus(shape: ParserErrorShape): number | undefined {
  const candidate = typeof shape.status === 'number'
    ? shape.status
    : typeof shape.statusCode === 'number'
      ? shape.statusCode
      : undefined;
  return candidate !== undefined && candidate >= 400 && candidate < 500 ? candidate : undefined;
}

function getParserError(error: unknown): HttpError | undefined {
  const shape = asParserError(error);
  if (!shape) return undefined;
  const type = typeof shape.type === 'string' ? shape.type : undefined;

  if (type === 'entity.parse.failed') {
    return new HttpError(400, 'BAD_REQUEST', 'Request body must contain valid JSON.');
  }
  if (type === 'entity.too.large') {
    return new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }
  if (type === 'charset.unsupported') {
    return new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Request charset is not supported.');
  }
  if (type === 'encoding.unsupported') {
    return new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Request encoding is not supported.');
  }

  const status = parserStatus(shape);
  const isBodyParserError = type?.startsWith('entity.') === true
    || type?.startsWith('request.') === true
    || type?.startsWith('stream.') === true
    || shape.expose === true;
  if (status === undefined || !isBodyParserError) return undefined;

  if (status === 413) {
    return new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  }
  if (status === 415) {
    return new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Request media type is not supported.');
  }
  if (status === 400) {
    return new HttpError(400, 'BAD_REQUEST', 'Request body could not be parsed.');
  }
  if (status === 403) {
    return new HttpError(403, 'FORBIDDEN', 'Request could not be verified.');
  }
  return new HttpError(status, 'BAD_REQUEST', 'Request failed.');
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
