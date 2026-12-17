import type { RequestHandler } from 'express';
import type { AuthAuditReader } from '../audit/audit.types';
import { getUserId } from '../../utils/request-user';
import { activityQuerySchema } from './users.validation';

export class ActivityController {
  constructor(private readonly service: AuthAuditReader) {}

  readonly list: RequestHandler = async (request, response) => {
    const { limit, cursor } = activityQuerySchema.parse(response.locals.validatedQuery);
    const result = await this.service.list(getUserId(request), limit, cursor);
    response.status(200).json({ data: result });
  };
}
