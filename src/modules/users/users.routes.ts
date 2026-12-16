import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { UsersController } from './users.controller';
import type { UsersService } from './users.service';
import { updateProfileSchema } from './users.validation';

export function createUsersRouter(service: UsersService): Router {
  const router = Router();
  const controller = new UsersController(service);

  router.get('/me', authenticate, ...endpointRateLimiters['profile-read'], controller.getProfile);
  router.patch(
    '/me',
    authenticate,
    ...endpointRateLimiters['profile-write'],
    validateBody(updateProfileSchema),
    controller.updateProfile,
  );
  return router;
}
