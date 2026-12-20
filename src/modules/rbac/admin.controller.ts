import type { Request, RequestHandler } from 'express';
import { getUserId } from '../../utils/request-user';
import { adminAnalysisParamsSchema, adminAnalysesQuerySchema, adminAuditEventsQuerySchema, adminCoachIdParamsSchema, adminCoachStudentParamsSchema, adminCoachStudentsQuerySchema, adminExportQuerySchema, adminRoleUpdateSchema, adminUserIdParamsSchema, adminUsersQuerySchema } from './rbac.validation';
import type { AdminService } from './admin.service';
import type { RequestAuditContext } from './rbac.types';
import { requestAuditContext } from '../../utils/request-context';
import type { ReauthProof } from '../users/account.types';

const RECENT_REAUTH_MS = 15 * 60_000;

function proof(request: Request): ReauthProof {
  const body = request.body as { password?: string; currentPassword?: string } | undefined;
  const authenticatedAt = request.session.authenticatedAt;
  return {
    password: body?.password ?? body?.currentPassword,
    recentReauth: typeof authenticatedAt === 'number' && Date.now() - authenticatedAt <= RECENT_REAUTH_MS,
  };
}

export class AdminController {
  constructor(private readonly service: AdminService) {}

  readonly listUsers: RequestHandler = async (request, response) => {
    const query = adminUsersQuerySchema.parse(response.locals.validatedQuery);
    const data = await this.service.listUsers(query);
    response.status(200).json({ data });
  };

  readonly getUser: RequestHandler = async (request, response) => {
    const { userId } = adminUserIdParamsSchema.parse(response.locals.validatedParams);
    const user = await this.service.getUser(userId);
    response.status(200).json({ data: { user } });
  };

  readonly changeRole: RequestHandler = async (request, response) => {
    const { userId } = adminUserIdParamsSchema.parse(response.locals.validatedParams);
    const { role } = adminRoleUpdateSchema.parse(request.body);
    const user = await this.service.changeRole(
      getUserId(request),
      userId,
      role,
      auditContext(request),
      proof(request),
    );
    response.status(200).json({ data: { user } });
  };

  readonly deactivateUser: RequestHandler = async (request, response) => {
    const { userId } = adminUserIdParamsSchema.parse(response.locals.validatedParams);
    const user = await this.service.deactivateUser(
      getUserId(request),
      userId,
      auditContext(request),
      proof(request),
    );
    response.status(200).json({ data: { user } });
  };

  readonly reactivateUser: RequestHandler = async (request, response) => {
    const { userId } = adminUserIdParamsSchema.parse(response.locals.validatedParams);
    const user = await this.service.reactivateUser(
      getUserId(request),
      userId,
      auditContext(request),
      proof(request),
    );
    response.status(200).json({ data: { user } });
  };

  readonly revokeSessions: RequestHandler = async (request, response) => {
    const { userId } = adminUserIdParamsSchema.parse(response.locals.validatedParams);
    const data = await this.service.revokeSessions(
      getUserId(request),
      userId,
      auditContext(request),
      proof(request),
    );
    response.status(200).json({ data });
  };

  readonly listCoachStudents: RequestHandler = async (request, response) => {
    const { coachId } = adminCoachIdParamsSchema.parse(response.locals.validatedParams);
    const query = adminCoachStudentsQuerySchema.parse(response.locals.validatedQuery);
    const data = await this.service.listCoachStudents(coachId, query);
    response.status(200).json({ data });
  };

  readonly assignCoachStudent: RequestHandler = async (request, response) => {
    const { coachId, studentId } = adminCoachStudentParamsSchema.parse(
      response.locals.validatedParams,
    );
    const link = await this.service.assignCoachStudent(
      getUserId(request),
      coachId,
      studentId,
      auditContext(request),
      proof(request),
    );
    response.status(200).json({ data: { link } });
  };

  readonly unassignCoachStudent: RequestHandler = async (request, response) => {
    const { coachId, studentId } = adminCoachStudentParamsSchema.parse(
      response.locals.validatedParams,
    );
    await this.service.unassignCoachStudent(
      getUserId(request),
      coachId,
      studentId,
      auditContext(request),
      proof(request),
    );
    response.status(204).end();
  };

  readonly listAnalyses: RequestHandler = async (request, response) => {
    const query = adminAnalysesQuerySchema.parse(response.locals.validatedQuery);
    const data = await this.service.listAnalyses(query);
    response.status(200).json({ data });
  };

  readonly getAnalysis: RequestHandler = async (request, response) => {
    const { analysisId } = adminAnalysisParamsSchema.parse(response.locals.validatedParams);
    const analysis = await this.service.getAnalysis(analysisId);
    response.status(200).json({ data: { analysis } });
  };

  readonly getAnalysisStatus: RequestHandler = async (request, response) => {
    const { analysisId } = adminAnalysisParamsSchema.parse(response.locals.validatedParams);
    const analysis = await this.service.getAnalysisStatus(analysisId);
    response.status(200).json({ data: { analysis } });
  };

  readonly getAnalysisVisualizations: RequestHandler = async (request, response) => {
    const { analysisId } = adminAnalysisParamsSchema.parse(response.locals.validatedParams);
    const data = await this.service.getAnalysisVisualizations(analysisId);
    response.status(200).json({ data });
  };

  readonly exportAnalysis: RequestHandler = async (request, response) => {
    const { analysisId } = adminAnalysisParamsSchema.parse(response.locals.validatedParams);
    const { format } = adminExportQuerySchema.parse(response.locals.validatedQuery);
    const result = await this.service.exportAnalysis(analysisId, format);
    response.status(200)
      .set({
        'Content-Type': result.contentType,
        'Content-Disposition': `attachment; filename="${result.filename}"`,
        ...(result.warnings?.length ? { 'X-Export-Warning': result.warnings.join('; ') } : {}),
      })
      .send(result.body);
  };

  readonly listAuditEvents: RequestHandler = async (request, response) => {
    const query = adminAuditEventsQuerySchema.parse(response.locals.validatedQuery);
    const data = await this.service.listAuditEvents(query);
    response.status(200).json({ data });
  };
}

function auditContext(request: Request): RequestAuditContext {
  return requestAuditContext(request);
}
