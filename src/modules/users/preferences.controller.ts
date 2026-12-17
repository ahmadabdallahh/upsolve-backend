import type { RequestHandler } from 'express';
import { getUserId } from '../../utils/request-user';
import type { PreferencesService } from './preferences.service';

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
}
