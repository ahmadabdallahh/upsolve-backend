import type { RequestHandler } from 'express';
import { NotFoundError } from '../utils/application-error';

export const notFoundMiddleware: RequestHandler = (req, _res, next) => {
  next(new NotFoundError());
};
