import type { RequestHandler } from 'express';
import { HttpError } from '../../utils/application-error';
import { getUserId } from '../../utils/request-user';
import type { PreferencesService } from './preferences.service';
import {
  unsubscribeBodySchema,
  unsubscribeQuerySchema,
  unsubscribeTokenSchema,
} from './preferences.validation';

export class PreferencesController {
  constructor(private readonly service: PreferencesService) {}

  readonly get: RequestHandler = async (request, response) => {
    const preferences = await this.service.get(getUserId(request));
    response.status(200).json({ data: { preferences } });
  };

  readonly update: RequestHandler = async (request, response) => {
    const preferences = await this.service.update(getUserId(request), request.body);
    response.status(200).json({ data: { preferences } });
  };

  readonly reset: RequestHandler = async (request, response) => {
    const preferences = await this.service.reset(getUserId(request));
    response.status(200).json({ data: { preferences } });
  };

  readonly validateUnsubscribe: RequestHandler = async (request, response) => {
    const { token: queryToken } = unsubscribeQuerySchema.parse(response.locals.validatedQuery);
    const headerToken = request.get('X-Unsubscribe-Token');
    const parsed = unsubscribeTokenSchema.safeParse(headerToken ?? queryToken);
    if (!parsed.success) {
      throw new HttpError(
        422,
        'VALIDATION_ERROR',
        'Unsubscribe token is missing or invalid.',
        parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          code: issue.code,
        })),
      );
    }
    const result = this.service.validateUnsubscribe(parsed.data);
    response.status(200).json({ data: result });
  };

  readonly unsubscribe: RequestHandler = async (request, response) => {
    const { token } = unsubscribeBodySchema.parse(request.body);
    const result = await this.service.unsubscribe(token);
    response.status(200).json({ data: result });
  };

  readonly unsubscribeOneClick: RequestHandler = async (request, response) => {
    const body = typeof request.body === 'object' && request.body !== null
      ? request.body as { token?: unknown }
      : undefined;
    const parsed = unsubscribeTokenSchema.safeParse(request.query.token ?? body?.token);
    if (!parsed.success) {
      throw new HttpError(
        422,
        'VALIDATION_ERROR',
        'Unsubscribe token is missing or invalid.',
        parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          code: issue.code,
        })),
      );
    }
    const result = await this.service.unsubscribe(parsed.data);
    response.status(200).json({ data: result });
  };
}
