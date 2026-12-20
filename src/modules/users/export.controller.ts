import type { Request, RequestHandler, Response } from 'express';
import { logger } from '../../utils/logger';
import { requestAuditContext } from '../../utils/request-context';
import { getUserId } from '../../utils/request-user';
import type { ExportService } from './export.service';
import { exportBodySchema, exportPostQuerySchema, exportQuerySchema } from './users.validation';

const RECENT_REAUTH_MS = 15 * 60_000;

export class ExportController {
  constructor(private readonly service: ExportService) {}

  readonly download: RequestHandler = async (request, response) => {
    const { format, password, currentPassword } = exportQuerySchema.parse(response.locals.validatedQuery);
    await this.send(request, response, format, password ?? currentPassword);
  };

  readonly downloadPost: RequestHandler = async (request, response) => {
    const { format } = exportPostQuerySchema.parse(response.locals.validatedQuery);
    const { password, currentPassword } = exportBodySchema.parse(request.body ?? {});
    await this.send(request, response, format, password ?? currentPassword);
  };

  private async send(
    request: Request,
    response: Response,
    format: 'json' | 'csv',
    password: string | undefined,
  ): Promise<void> {
    const userId = getUserId(request);
    await this.service.authorize?.(userId, proof(request, password));
    response.setHeader('Cache-Control', 'no-store, private');
    if (format === 'csv') {
      const result = await this.service.csv(userId);
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      response.status(200).send(result.data);
      if (this.service.recordExport) await this.service.recordExport(userId, requestAuditContext(request));
      return;
    }
    const filename = this.service.jsonFilename();
    let headersStarted = false;
    const startHeaders = () => {
      if (headersStarted) return;
      headersStarted = true;
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      response.status(200);
    };
    try {
      await this.service.streamJson(userId, async (chunk) => {
        if (response.destroyed || response.writableEnded) return;
        startHeaders();
        await writeChunk(response, chunk);
      });
      if (!headersStarted && !response.destroyed && !response.writableEnded) startHeaders();
      if (!response.writableEnded && !response.destroyed) response.end();
      if (this.service.recordExport) await this.service.recordExport(userId, requestAuditContext(request));
    } catch (error) {
      if (!headersStarted) throw error;
      logger.error('user_export_stream_failed', {
        userId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      if (!response.destroyed) response.destroy(error instanceof Error ? error : undefined);
    }
  }
}

function proof(request: Request, password: string | undefined) {
  const authenticatedAt = (request as Request & { session?: { authenticatedAt?: unknown } })
    .session?.authenticatedAt;
  return {
    password,
    recentReauth: typeof authenticatedAt === 'number' && Date.now() - authenticatedAt <= RECENT_REAUTH_MS,
  };
}

function writeChunk(response: Response, chunk: string): Promise<void> {
  if (response.destroyed) return Promise.resolve();
  if (response.write(chunk)) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      response.off('drain', onDrain);
      response.off('error', onError);
      response.off('close', onClose);
    };
    const onDrain = () => { cleanup(); resolve(); };
    const onError = (error: Error) => { cleanup(); reject(error); };
    const onClose = () => { cleanup(); resolve(); };
    response.once('drain', onDrain);
    response.once('error', onError);
    response.once('close', onClose);
  });
}
