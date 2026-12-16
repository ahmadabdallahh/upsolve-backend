import type { RequestHandler } from 'express';
import type { AnalysisHistoryService } from './analysis-history.service';
import {
  analysisIdParamsSchema,
  exportQuerySchema,
  listAnalysesQuerySchema,
  shareTokenParamsSchema,
} from './analysis.validation';
import type { AnalysisShareService } from './analysis-share.service';
import { getUserId } from '../../utils/request-user';

export class AnalysisHistoryController {
  constructor(private readonly service: AnalysisHistoryService) {}

  readonly list: RequestHandler = async (request, response) => {
    const query = listAnalysesQuerySchema.parse(response.locals.validatedQuery);
    const data = await this.service.list(getUserId(request), query);
    response.status(200).json({ data });
  };

  readonly get: RequestHandler = async (request, response) => {
    const { analysisId } = analysisIdParamsSchema.parse(response.locals.validatedParams);
    const analysis = await this.service.get(getUserId(request), analysisId);
    response.status(200).json({ data: { analysis } });
  };

  readonly status: RequestHandler = async (request, response) => {
    const { analysisId } = analysisIdParamsSchema.parse(response.locals.validatedParams);
    const analysis = await this.service.status(getUserId(request), analysisId);
    response.status(200).json({ data: { analysis } });
  };

  readonly exportReport: RequestHandler = async (request, response) => {
    const { analysisId } = analysisIdParamsSchema.parse(response.locals.validatedParams);
    const { format } = exportQuerySchema.parse(response.locals.validatedQuery);
    const result = await this.service.export(getUserId(request), analysisId, format);
    response.status(200)
      .set({
        'Content-Type': result.contentType,
        'Content-Disposition': `attachment; filename="${result.filename}"`,
      })
      .send(result.body);
  };

  readonly visualizations: RequestHandler = async (request, response) => {
    const { analysisId } = analysisIdParamsSchema.parse(response.locals.validatedParams);
    const data = await this.service.visualizations(getUserId(request), analysisId);
    response.status(200).json({ data });
  };

  readonly delete: RequestHandler = async (request, response) => {
    const { analysisId } = analysisIdParamsSchema.parse(response.locals.validatedParams);
    await this.service.delete(getUserId(request), analysisId);
    response.status(204).end();
  };
}

export class AnalysisShareController {
  constructor(private readonly service: AnalysisShareService) {}

  readonly create: RequestHandler = async (request, response) => {
    const { analysisId } = analysisIdParamsSchema.parse(response.locals.validatedParams);
    const share = await this.service.create(getUserId(request), analysisId);
    response.status(200).json({ data: { share } });
  };

  readonly revoke: RequestHandler = async (request, response) => {
    const { analysisId } = analysisIdParamsSchema.parse(response.locals.validatedParams);
    await this.service.revoke(getUserId(request), analysisId);
    response.status(204).end();
  };

  readonly getPublic: RequestHandler = async (request, response) => {
    const { token } = shareTokenParamsSchema.parse(response.locals.validatedParams);
    const analysis = await this.service.getPublic(token);
    response.status(200).json({ data: { analysis } });
  };
}
