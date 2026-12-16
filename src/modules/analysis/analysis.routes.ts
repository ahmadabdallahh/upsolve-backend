import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware';
import { AnalysisController } from './analysis.controller';
import type { AnalysisService } from './analysis.service';
import { AnalysisHistoryController } from './analysis-history.controller';
import type { AnalysisHistoryService } from './analysis-history.service';
import {
  analysisIdParamsSchema,
  createAnalysisSchema,
  listAnalysesQuerySchema,
} from './analysis.validation';

export function createAnalysisRouter(
  service: AnalysisService,
  historyService?: AnalysisHistoryService,
): Router {
  const router = Router();
  const controller = new AnalysisController(service);

  router.post(
    '/',
    authenticate,
    ...endpointRateLimiters['analysis-create'],
    validateBody(createAnalysisSchema),
    controller.create,
  );
  if (historyService) {
    const history = new AnalysisHistoryController(historyService);
    router.get(
      '/',
      authenticate,
      ...endpointRateLimiters['analysis-read'],
      validateQuery(listAnalysesQuerySchema),
      history.list,
    );
    router.get(
      '/:analysisId/visualizations',
      authenticate,
      ...endpointRateLimiters['analysis-read'],
      validateParams(analysisIdParamsSchema),
      history.visualizations,
    );
    router.get(
      '/:analysisId',
      authenticate,
      ...endpointRateLimiters['analysis-read'],
      validateParams(analysisIdParamsSchema),
      history.get,
    );
    router.delete(
      '/:analysisId',
      authenticate,
      ...endpointRateLimiters['analysis-write'],
      validateParams(analysisIdParamsSchema),
      history.delete,
    );
  }
  return router;
}
