import type { RequestHandler } from 'express';
import { getUserId } from '../../utils/request-user';
import type { CoachService } from './coach.service';
import { coachAnalysisParamsSchema, coachExportQuerySchema, coachStudentAnalysesQuerySchema, coachStudentParamsSchema, coachStudentsQuerySchema } from './rbac.validation';

export class CoachController {
  constructor(private readonly service: CoachService) {}

  readonly listStudents: RequestHandler = async (request, response) => {
    const query = coachStudentsQuerySchema.parse(response.locals.validatedQuery);
    const data = await this.service.listStudents(getUserId(request), query);
    response.status(200).json({ data });
  };

  readonly getStudent: RequestHandler = async (request, response) => {
    const { studentId } = coachStudentParamsSchema.parse(response.locals.validatedParams);
    const student = await this.service.getStudent(getUserId(request), studentId);
    response.status(200).json({ data: { student } });
  };

  readonly listAnalyses: RequestHandler = async (request, response) => {
    const { studentId } = coachStudentParamsSchema.parse(response.locals.validatedParams);
    const query = coachStudentAnalysesQuerySchema.parse(response.locals.validatedQuery);
    const data = await this.service.listStudentAnalyses(getUserId(request), studentId, query);
    response.status(200).json({ data });
  };

  readonly getAnalysis: RequestHandler = async (request, response) => {
    const { studentId, analysisId } = coachAnalysisParamsSchema.parse(
      response.locals.validatedParams,
    );
    const analysis = await this.service.getStudentAnalysis(
      getUserId(request),
      studentId,
      analysisId,
    );
    response.status(200).json({ data: { analysis } });
  };

  readonly getAnalysisStatus: RequestHandler = async (request, response) => {
    const { studentId, analysisId } = coachAnalysisParamsSchema.parse(
      response.locals.validatedParams,
    );
    const analysis = await this.service.getStudentAnalysisStatus(
      getUserId(request),
      studentId,
      analysisId,
    );
    response.status(200).json({ data: { analysis } });
  };

  readonly getAnalysisVisualizations: RequestHandler = async (request, response) => {
    const { studentId, analysisId } = coachAnalysisParamsSchema.parse(
      response.locals.validatedParams,
    );
    const data = await this.service.getStudentAnalysisVisualizations(
      getUserId(request),
      studentId,
      analysisId,
    );
    response.status(200).json({ data });
  };

  readonly exportAnalysis: RequestHandler = async (request, response) => {
    const { studentId, analysisId } = coachAnalysisParamsSchema.parse(
      response.locals.validatedParams,
    );
    const { format } = coachExportQuerySchema.parse(response.locals.validatedQuery);
    const result = await this.service.exportStudentAnalysis(
      getUserId(request),
      studentId,
      analysisId,
      format,
    );
    response.status(200)
      .set({
        'Content-Type': result.contentType,
        'Content-Disposition': `attachment; filename="${result.filename}"`,
        ...(result.warnings?.length ? { 'X-Export-Warning': result.warnings.join('; ') } : {}),
      })
      .send(result.body);
  };
}
