import { Router, type RequestHandler } from 'express';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateParams, validateQuery } from '../../middlewares/validate.middleware';
import { CoachController } from './coach.controller';
import type { CoachService } from './coach.service';
import {
  coachAnalysisParamsSchema,
  coachExportQuerySchema,
  coachStudentAnalysesQuerySchema,
  coachStudentParamsSchema,
  coachStudentsQuerySchema,
} from './rbac.validation';

export function createCoachRouter(service: CoachService, requireCoach: RequestHandler): Router {
  const router = Router();
  const controller = new CoachController(service);
  const profileRead = endpointRateLimiters['profile-read'];
  const analysisRead = endpointRateLimiters['analysis-read'];

  router.get(
    '/students',
    authenticate,
    requireCoach,
    ...profileRead,
    validateQuery(coachStudentsQuerySchema),
    controller.listStudents,
  );
  router.get(
    '/students/:studentId/analyses/:analysisId/status',
    authenticate,
    requireCoach,
    ...analysisRead,
    validateParams(coachAnalysisParamsSchema),
    controller.getAnalysisStatus,
  );
  router.get(
    '/students/:studentId/analyses/:analysisId/visualizations',
    authenticate,
    requireCoach,
    ...analysisRead,
    validateParams(coachAnalysisParamsSchema),
    controller.getAnalysisVisualizations,
  );
  router.get(
    '/students/:studentId/analyses/:analysisId/export',
    authenticate,
    requireCoach,
    ...analysisRead,
    validateParams(coachAnalysisParamsSchema),
    validateQuery(coachExportQuerySchema),
    controller.exportAnalysis,
  );
  router.get(
    '/students/:studentId/analyses/:analysisId',
    authenticate,
    requireCoach,
    ...analysisRead,
    validateParams(coachAnalysisParamsSchema),
    controller.getAnalysis,
  );
  router.get(
    '/students/:studentId/analyses',
    authenticate,
    requireCoach,
    ...analysisRead,
    validateParams(coachStudentParamsSchema),
    validateQuery(coachStudentAnalysesQuerySchema),
    controller.listAnalyses,
  );
  router.get(
    '/students/:studentId',
    authenticate,
    requireCoach,
    ...profileRead,
    validateParams(coachStudentParamsSchema),
    controller.getStudent,
  );

  return router;
}
