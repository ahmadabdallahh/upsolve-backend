import { Router } from 'express';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateQuery } from '../../middlewares/validate.middleware';
import { PreferencesController } from './preferences.controller';
import type { PreferencesService } from './preferences.service';
import { unsubscribeQuerySchema } from './preferences.validation';

export function createPreferencesRouter(service: PreferencesService): Router {
  const router = Router();
  const controller = new PreferencesController(service);
  router.get(
    '/unsubscribe',
    ...endpointRateLimiters['profile-read'],
    validateQuery(unsubscribeQuerySchema),
    controller.unsubscribe,
  );
  return router;
}
