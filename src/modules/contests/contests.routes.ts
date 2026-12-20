import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateParams, validateQuery } from '../../middlewares/validate.middleware';
import { ContestsController } from './contests.controller';
import type { ContestService } from './contest.service';
import {
  contestDetailQuerySchema,
  contestParamsSchema,
  listContestsQuerySchema,
} from './contests.validation';

export function createContestsRouter(service: ContestService): Router {
  const router = Router();
  const controller = new ContestsController(service);

  router.get(
    '/',
    authenticate,
    ...endpointRateLimiters['analysis-read'],
    validateQuery(listContestsQuerySchema),
    controller.list,
  );
  router.get(
    '/icpc',
    ...endpointRateLimiters['profile-read'],
    controller.listIcpc,
  );
  router.get(
    '/:contestId',
    authenticate,
    ...endpointRateLimiters['analysis-read'],
    validateParams(contestParamsSchema),
    validateQuery(contestDetailQuerySchema),
    controller.get,
  );
  return router;
}
