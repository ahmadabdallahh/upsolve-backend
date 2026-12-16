import type { RequestHandler } from 'express';
import type { AnalysisHistoryService } from './analysis-history.service';
import { analysisIdParamsSchema, listAnalysesQuerySchema } from './analysis.validation';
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
