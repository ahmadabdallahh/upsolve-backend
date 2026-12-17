import type { RequestHandler } from 'express';
import { getUserId } from '../../utils/request-user';
import type { AvatarService } from './avatar.service';

export class AvatarController {
  constructor(private readonly service: AvatarService) {}

  readonly upload: RequestHandler = async (request, response) => {
    const user = await this.service.upload(getUserId(request), request.file!.buffer);
    response.status(200).json({ data: { user } });
  };

  readonly remove: RequestHandler = async (request, response) => {
    const user = await this.service.remove(getUserId(request));
    response.status(200).json({ data: { user } });
  };

  readonly get: RequestHandler = async (_request, response) => {
    const { userId } = response.locals.validatedParams as { userId: string };
    const file = await this.service.get(userId);
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=60');
    response.status(200).send(file.buffer);
  };
}
