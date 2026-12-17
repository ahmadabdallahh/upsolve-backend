import type { RequestHandler } from 'express';
import { getUserId } from '../../utils/request-user';
import type { UsersService } from './users.service';

export class UsersController {
  constructor(private readonly service: UsersService) {}

  readonly getProfile: RequestHandler = async (request, response) => {
    const user = await this.service.getProfile(getUserId(request));
    response.status(200).json({ data: { user } });
  };

  readonly updateProfile: RequestHandler = async (request, response) => {
    const user = await this.service.updateProfile(getUserId(request), request.body);
    response.status(200).json({ data: { user } });
  };

  readonly checkUsername: RequestHandler = async (request, response) => {
    const { username } = response.locals.validatedQuery as { username: string };
    const available = await this.service.isUsernameAvailable(username, getUserId(request));
    response.status(200).json({ data: { username, available } });
  };
}
