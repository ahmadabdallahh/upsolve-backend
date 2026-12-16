import type { RequestHandler, Response } from 'express';
import type { AnalysisEvents } from './analysis.events';
import type { AnalysisRecord } from './analysis.types';
import type { AnalysisService } from './analysis.service';
import { idempotencyKeySchema } from './analysis.validation';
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
    const result = await this.service.create(userId, request.body.codeforcesUsername, idempotencyKey);
    const record = result.record;
    const { writer, cancellation, cancelOnClose } = openSseStream(response);

    writer.send({
      event: 'meta',
      data: { analysisId: record.id, status: 'processing', createdAt: record.createdAt },
    });
    if (response.destroyed) cancellation.abort(new Error('Client disconnected.'));

    const heartbeat = setInterval(() => writer.heartbeat(), 15_000);
    heartbeat.unref();
    try {
      const events = createEventHandlers(writer);
      if (result.created) {
        await this.service.process(record, userId, cancellation.signal, events, request.requestId);
      } else {
        await this.service.replay(record, userId, cancellation.signal, events);
      }
    } catch (error) {
      if (!(error instanceof FailurePersistenceError)) {
        sendFailureEvent(writer, record, request.requestId, error);
      }
    } finally {
      clearInterval(heartbeat);
      response.removeListener('close', cancelOnClose);
      writer.close();
    }
  };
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

function openSseStream(response: Response): {
  writer: SSEWriter;
  cancellation: AbortController;
  cancelOnClose: () => void;
} {
  const writer = new SSEWriter(response);
  const cancellation = new AbortController();
  const cancelOnClose = () => {
    if (!response.writableEnded) cancellation.abort(new Error('Client disconnected.'));
  };
  response.once('close', cancelOnClose);
  writer.start();
  return { writer, cancellation, cancelOnClose };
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
