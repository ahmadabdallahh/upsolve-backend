import type { RequestHandler } from 'express';
import type { ZodType } from 'zod';
import { HttpError } from '../utils/http-error';

export function validateBody(schema: ZodType): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body ?? {});

    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        code: issue.code,
      }));
      next(new HttpError(422, 'VALIDATION_ERROR', 'Request validation failed.', details));
      return;
    }

    req.body = result.data;
    next();
  };
}

export function validateQuery(
  schema: ZodType,
  failure: { status?: number; code?: string } = {},
): RequestHandler {
  return (req, res, next) => {
    const result = schema.safeParse(req.query);

    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        code: issue.code,
      }));
      next(new HttpError(
        failure.status ?? 422,
        failure.code ?? 'VALIDATION_ERROR',
        'Request query parameters are invalid.',
        details,
      ));
      return;
    }

    res.locals.validatedQuery = result.data;
    next();
  };
}

export function validateParams(schema: ZodType): RequestHandler {
  return (req, res, next) => {
    const result = schema.safeParse(req.params);
    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        code: issue.code,
      }));
      next(new HttpError(422, 'VALIDATION_ERROR', 'Request path parameters are invalid.', details));
      return;
    }
    res.locals.validatedParams = result.data;
    next();
  };
}
