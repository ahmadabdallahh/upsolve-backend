import { Router } from 'express';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateParams, validateQuery } from '../../middlewares/validate.middleware';
import { AvatarController } from './avatar.controller';
import type { AvatarService } from './avatar.service';
import { avatarParamsSchema, avatarQuerySchema } from './users.validation';

export function createAvatarRouter(service: AvatarService): Router {
  const router = Router();
  const controller = new AvatarController(service);
  router.get(
    '/:userId',
    ...endpointRateLimiters['profile-read'],
    validateParams(avatarParamsSchema),
    validateQuery(avatarQuerySchema),
    controller.get,
  );
  return router;
}
