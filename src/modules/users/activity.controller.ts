import type { RequestHandler } from 'express';
import type { AuthAuditService } from '../audit/audit.service';
import { getUserId } from '../../utils/request-user';

export class ActivityController {
  constructor(private readonly service: AuthAuditService) {}

  readonly list: RequestHandler = async (request, response) => {
    const { limit, cursor } = response.locals.validatedQuery as { limit: number; cursor?: string };
    const result = await this.service.list(getUserId(request), limit, cursor);
    response.status(200).json({ data: result });
  };
}
