import type { RequestHandler } from 'express';
import { getUserId } from '../../utils/request-user';
import type { UsersService } from './users.service';
import { usernameAvailabilityQuerySchema } from './users.validation';

export class UsersController {
  constructor(private readonly service: UsersService) {}

  readonly getProfile: RequestHandler = async (request, response) => {
    const data = await this.service.getProfileOverview(getUserId(request));
    response.status(200).json({ data });
  };

  readonly listCoaches: RequestHandler = async (request, response) => {
    const coaches = await this.service.listCoaches(getUserId(request));
    response.status(200).json({ data: { coaches } });
  };

  readonly updateProfile: RequestHandler = async (request, response) => {
    const user = await this.service.updateProfile(getUserId(request), request.body);
    response.status(200).json({ data: { user } });
  };

  readonly checkUsername: RequestHandler = async (request, response) => {
    const { username } = usernameAvailabilityQuerySchema.parse(response.locals.validatedQuery);
    const available = await this.service.isUsernameAvailable(username, getUserId(request));
    response.status(200).json({ data: { username, available } });
  };
}
