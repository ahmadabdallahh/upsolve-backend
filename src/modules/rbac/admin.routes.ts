import { Router, type RequestHandler } from 'express';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware';
import { AdminController } from './admin.controller';
import type { AdminService } from './admin.service';
import {
  adminAnalysisParamsSchema,
  adminAnalysesQuerySchema,
  adminAuditEventsQuerySchema,
  adminCoachIdParamsSchema,
  adminCoachStudentParamsSchema,
  adminCoachStudentsQuerySchema,
  adminExportQuerySchema,
  adminReauthSchema,
  adminRoleUpdateSchema,
  adminUserIdParamsSchema,
  adminUsersQuerySchema,
} from './rbac.validation';

export function createAdminRouter(service: AdminService, requireAdmin: RequestHandler): Router {
  const router = Router();
  const controller = new AdminController(service);
  const read = endpointRateLimiters['profile-read'];
  const write = endpointRateLimiters['profile-write'];

  router.get(
    '/users',
    authenticate,
    requireAdmin,
    ...read,
    validateQuery(adminUsersQuerySchema),
    controller.listUsers,
  );
  router.get(
    '/users/:userId',
    authenticate,
    requireAdmin,
    ...read,
    validateParams(adminUserIdParamsSchema),
    controller.getUser,
  );
  router.patch(
    '/users/:userId/role',
    authenticate,
    requireAdmin,
    ...write,
    validateParams(adminUserIdParamsSchema),
    validateBody(adminRoleUpdateSchema),
    controller.changeRole,
  );
  router.post(
    '/users/:userId/deactivate',
    authenticate,
    requireAdmin,
    ...write,
    validateParams(adminUserIdParamsSchema),
    validateBody(adminReauthSchema),
    controller.deactivateUser,
  );
  router.post(
    '/users/:userId/reactivate',
    authenticate,
    requireAdmin,
    ...write,
    validateParams(adminUserIdParamsSchema),
    validateBody(adminReauthSchema),
    controller.reactivateUser,
  );
  router.delete(
    '/users/:userId/sessions',
    authenticate,
    requireAdmin,
    ...write,
    validateParams(adminUserIdParamsSchema),
    validateBody(adminReauthSchema),
    controller.revokeSessions,
  );
  router.get(
    '/coaches/:coachId/students',
    authenticate,
    requireAdmin,
    ...read,
    validateParams(adminCoachIdParamsSchema),
    validateQuery(adminCoachStudentsQuerySchema),
    controller.listCoachStudents,
  );
  router.put(
    '/coaches/:coachId/students/:studentId',
    authenticate,
    requireAdmin,
    ...write,
    validateParams(adminCoachStudentParamsSchema),
    validateBody(adminReauthSchema),
    controller.assignCoachStudent,
  );
  router.delete(
    '/coaches/:coachId/students/:studentId',
    authenticate,
    requireAdmin,
    ...write,
    validateParams(adminCoachStudentParamsSchema),
    validateBody(adminReauthSchema),
    controller.unassignCoachStudent,
  );
  router.get(
    '/analyses',
    authenticate,
    requireAdmin,
    ...read,
    validateQuery(adminAnalysesQuerySchema),
    controller.listAnalyses,
  );
  router.get(
    '/analyses/:analysisId/status',
    authenticate,
    requireAdmin,
    ...read,
    validateParams(adminAnalysisParamsSchema),
    controller.getAnalysisStatus,
  );
  router.get(
    '/analyses/:analysisId/visualizations',
    authenticate,
    requireAdmin,
    ...read,
    validateParams(adminAnalysisParamsSchema),
    controller.getAnalysisVisualizations,
  );
  router.get(
    '/analyses/:analysisId/export',
    authenticate,
    requireAdmin,
    ...read,
    validateParams(adminAnalysisParamsSchema),
    validateQuery(adminExportQuerySchema),
    controller.exportAnalysis,
  );
  router.get(
    '/analyses/:analysisId',
    authenticate,
    requireAdmin,
    ...read,
    validateParams(adminAnalysisParamsSchema),
    controller.getAnalysis,
  );
  router.get(
    '/audit-events',
    authenticate,
    requireAdmin,
    ...read,
    validateQuery(adminAuditEventsQuerySchema),
    controller.listAuditEvents,
  );

  return router;
}
