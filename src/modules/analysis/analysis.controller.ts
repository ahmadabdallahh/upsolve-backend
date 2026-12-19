import type { Request, RequestHandler, Response } from 'express';
import type { AnalysisEvents } from './analysis.events';
import type { CreateAnalysisResult, AnalysisRecord } from './analysis.types';
import type { AnalysisService } from './analysis.service';
import type { AiRunSelection } from '../ai/ai-settings.service';
import type { AiProviderId } from '../ai/model-catalog';
import { analysisIdParamsSchema, idempotencyKeySchema } from './analysis.validation';
import { FailurePersistenceError } from './streaming/analysis-failure';
import { SSEWriter } from './streaming/sse-writer';
import { HttpError } from '../../utils/application-error';
import { logger } from '../../utils/logger';
import { getUserId } from '../../utils/request-user';

export class AnalysisController {
  constructor(private readonly service: AnalysisService) {}

  readonly create: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const idempotencyKey = getIdempotencyKey(request);
    const result = await this.service.create(
      userId,
      request.body.codeforcesUsername,
      idempotencyKey,
      request.body.selection,
    );
    await this.stream(request, response, result, userId, selectionFromBody(request.body));
  };

  readonly retry: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const { analysisId } = analysisIdParamsSchema.parse(response.locals.validatedParams);
    const result = await this.service.retry(userId, analysisId, getIdempotencyKey(request));
    await this.stream(request, response, result, userId, selectionFromBody(request.body));
  };

  readonly cancel: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const { analysisId } = analysisIdParamsSchema.parse(response.locals.validatedParams);
    await this.service.cancel(userId, analysisId);
    response.status(202).json({ data: { analysisId, status: 'cancelled' } });
  };

  private async stream(
    request: Request,
    response: Response,
    result: CreateAnalysisResult,
    userId: string,
    selection?: AiRunSelection,
  ): Promise<void> {
    const record = result.record;
    const ownsController = result.created;
    const writer = new SSEWriter(response);
    const cancellation = new AbortController();
    let closeReplay: (() => void) | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let metaSent = false;
    let setupComplete = false;
    try {
      if (ownsController) {
        this.service.registerController(record.id, cancellation);
      } else {
        closeReplay = () => {
          if (!response.writableEnded) cancellation.abort(new Error('Client disconnected.'));
        };
        response.once('close', closeReplay);
      }
      writer.start();
      writer.send({
        event: 'meta',
        data: { analysisId: record.id, status: 'processing', createdAt: record.createdAt },
      });
      metaSent = true;
      setupComplete = true;
      heartbeat = setInterval(() => writer.heartbeat(), 15_000);
      heartbeat.unref();
      const events = createEventHandlers(writer);
      if (result.created) {
        await this.service.process(record, userId, cancellation.signal, events, request.requestId, selection);
      } else {
        await this.service.replay(record, userId, cancellation.signal, events);
      }
    } catch (error) {
      if (!setupComplete) {
        logger.error('analysis.stream_setup_failed', {
          analysisId: record.id,
          requestId: request.requestId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
        if (metaSent) safeSendFailureEvent(writer, record, request.requestId, error);
        if (ownsController) {
          try {
            await this.service.failSetup(record, userId, request.requestId, error);
          } catch (persistError) {
            logger.error('analysis.stream_setup_persistence_failed', {
              analysisId: record.id,
              requestId: request.requestId,
              errorName: persistError instanceof Error ? persistError.name : 'UnknownError',
            });
          }
        }
      } else if (!(error instanceof FailurePersistenceError)) {
        sendFailureEvent(writer, record, request.requestId, error);
      }
    } finally {
      if (ownsController) this.service.unregisterController(record.id, cancellation);
      if (closeReplay) response.removeListener('close', closeReplay);
      if (heartbeat) clearInterval(heartbeat);
      writer.close();
    }
  }
}

function selectionFromBody(body: unknown): AiRunSelection | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const candidate = body as { aiProvider?: AiProviderId; aiModel?: string };
  if (!candidate.aiProvider || !candidate.aiModel) return undefined;
  return { provider: candidate.aiProvider, model: candidate.aiModel };
}

function getIdempotencyKey(request: Parameters<RequestHandler>[0]): string | undefined {
  const raw = request.get('Idempotency-Key');
  if (raw === undefined) return undefined;
  const parsed = idempotencyKeySchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(422, 'VALIDATION_ERROR', 'The Idempotency-Key header is invalid.');
  }
  return parsed.data;
}

function createEventHandlers(writer: SSEWriter): AnalysisEvents {
  return {
    progress: (data) => { writer.send({ event: 'progress', data }); },
    section: (section, output) => { writer.send({ event: 'section', data: { section, output } }); },
    complete: (data) => {
      writer.send({
        event: 'complete',
        data: { ...data, status: 'completed' },
      });
    },
    error: (data) => { writer.send({ event: 'error', data }); },
  };
}

function safeSendFailureEvent(
  writer: SSEWriter,
  record: AnalysisRecord,
  requestId: string,
  error: unknown,
): void {
  try {
    sendFailureEvent(writer, record, requestId, error);
  } catch (sendError) {
    logger.error('analysis.stream_error_send_failed', {
      analysisId: record.id,
      requestId,
      errorName: sendError instanceof Error ? sendError.name : 'UnknownError',
    });
  }
}

function sendFailureEvent(
  writer: SSEWriter,
  record: AnalysisRecord,
  requestId: string,
  error: unknown,
): void {
  logger.error('analysis.stream_failed', {
    analysisId: record.id,
    requestId,
    errorName: error instanceof Error ? error.name : 'UnknownError',
  });
  writer.send({
    event: 'error',
    data: {
      code: 'ANALYSIS_FAILED',
      message: 'Analysis could not be completed.',
      retryable: false,
      stage: 'analysis_failed',
    },
  });
}
