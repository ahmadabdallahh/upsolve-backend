import type { RequestHandler } from 'express';
import { getUserId } from '../../utils/request-user';
import type { ExportService } from './export.service';
import { exportQuerySchema } from './users.validation';

export class ExportController {
  constructor(private readonly service: ExportService) {}

  readonly download: RequestHandler = async (request, response) => {
    const { format } = exportQuerySchema.parse(response.locals.validatedQuery);
    const userId = getUserId(request);
    response.setHeader('Cache-Control', 'no-store, private');
    if (format === 'csv') {
      const result = await this.service.csv(userId);
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      response.status(200).send(result.data);
      return;
    }
    const result = await this.service.json(userId);
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    response.status(200).send(JSON.stringify(result.data));
  };
}
