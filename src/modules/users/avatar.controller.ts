import type { RequestHandler } from 'express';
import { HttpError } from '../../utils/application-error';
import { getUserId } from '../../utils/request-user';
import type { AvatarService } from './avatar.service';
import { avatarParamsSchema } from './users.validation';

export class AvatarController {
  constructor(private readonly service: AvatarService) {}

  readonly upload: RequestHandler = async (request, response) => {
    const file = request.file;
    if (!file) throw new HttpError(422, 'VALIDATION_ERROR', 'An avatar file is required.');
    const user = await this.service.upload(getUserId(request), file.buffer);
    response.status(200).json({ data: { user } });
  };

  readonly remove: RequestHandler = async (request, response) => {
    const user = await this.service.remove(getUserId(request));
    response.status(200).json({ data: { user } });
  };

  readonly get: RequestHandler = async (_request, response) => {
    const { userId } = avatarParamsSchema.parse(response.locals.validatedParams);
    const file = await this.service.get(userId);
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    response.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=60');
    response.status(200).send(file.buffer);
  };
}
