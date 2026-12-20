import { Router } from 'express';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateBody, validateQuery } from '../../middlewares/validate.middleware';
import { PreferencesController } from './preferences.controller';
import type { PreferencesService } from './preferences.service';
import { unsubscribeBodySchema, unsubscribeQuerySchema } from './preferences.validation';

export function createPreferencesRouter(service: PreferencesService): Router {
  const router = Router();
  const controller = new PreferencesController(service);
  router.get(
    '/unsubscribe',
    ...endpointRateLimiters['profile-read'],
    validateQuery(unsubscribeQuerySchema),
    controller.validateUnsubscribe,
  );
  router.post(
    '/unsubscribe/one-click',
    ...endpointRateLimiters['profile-read'],
    controller.unsubscribeOneClick,
  );
  router.post(
    '/unsubscribe',
    ...endpointRateLimiters['profile-read'],
    validateBody(unsubscribeBodySchema),
    controller.unsubscribe,
  );
  return router;
}
