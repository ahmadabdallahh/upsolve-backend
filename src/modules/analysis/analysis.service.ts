import { setTimeout as sleep } from 'node:timers/promises';
import {
  AIProviderError,
  AnalysisError,
  CodeforcesError,
  ConflictError,
  HttpError,
  NotFoundError,
} from '../../utils/application-error';
import { logger } from '../../utils/logger';
import type { AnalysisSectionName } from '../ai/section-schemas';
import type { MailDelivery } from '../mail/mail.types';
import type { AnalysisEvents } from './analysis.events';
import type { AnalysisPipelinePort } from './analysis.pipeline';
import type { CreateAnalysisResult, AnalysisRecord, AnalysisRepository } from './analysis.types';
import { FailurePersistenceError } from './streaming/analysis-failure';
import type { AnalysisFailurePayload } from './streaming/sse.types';

export class AnalysisService {
  private readonly controllers = new Map<string, AbortController>();

  constructor(
    private readonly repository: AnalysisRepository,
    private readonly pipeline: AnalysisPipelinePort,
    private readonly mailer?: MailDelivery,
  ) {}

  async create(
    userId: string,
    codeforcesUsername?: string,
    idempotencyKey?: string,
  ): Promise<CreateAnalysisResult> {
    const handle = await this.resolveHandle(userId, codeforcesUsername);
    const result = await this.repository.createAndStart(userId, handle, idempotencyKey);
    if (!result) {
      throw new HttpError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email before creating an analysis.');
    }
    if (result.record.codeforcesUsername !== handle) {
      throw new ConflictError('IDEMPOTENCY_CONFLICT', 'That Idempotency-Key was used for a different request.');
    }
    return result;
  }

  async retry(
    userId: string,
    analysisId: string,
    idempotencyKey?: string,
  ): Promise<CreateAnalysisResult> {
    const original = await this.repository.findOwned(analysisId, userId);
    if (!original) throw new NotFoundError();
    if (original.status !== 'failed' && original.status !== 'cancelled') {
      throw new ConflictError('ANALYSIS_NOT_RETRYABLE', 'Only failed or cancelled analyses can be retried.');
    }
    const result = await this.repository.createRetry?.(userId, original, idempotencyKey);
    if (!result) throw new HttpError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email before creating an analysis.');
    if (result.record.codeforcesUsername !== original.codeforcesUsername) {
      throw new ConflictError('IDEMPOTENCY_CONFLICT', 'That Idempotency-Key was used for a different request.');
    }
    return result;
  }

  async cancel(userId: string, analysisId: string): Promise<void> {
    const record = await this.repository.findOwned(analysisId, userId);
    if (!record) throw new NotFoundError();
    if (record.status !== 'pending' && record.status !== 'processing') {
      throw new ConflictError('ANALYSIS_NOT_ACTIVE', 'Only pending or processing analyses can be cancelled.');
    }
    const result = await this.repository.cancelActive?.(analysisId, userId);
    if (result === 'not_found') throw new NotFoundError();
    if (result === 'conflict') {
      throw new ConflictError('ANALYSIS_NOT_ACTIVE', 'Only pending or processing analyses can be cancelled.');
    }
    this.controllers.get(analysisId)?.abort(new Error('Analysis cancelled by user.'));
  }

  registerController(analysisId: string, controller: AbortController): void {
    this.controllers.set(analysisId, controller);
  }

  unregisterController(analysisId: string, controller: AbortController): void {
    if (this.controllers.get(analysisId) === controller) this.controllers.delete(analysisId);
  }

  async replay(
    record: AnalysisRecord,
    userId: string,
    signal: AbortSignal,
    events: AnalysisEvents,
  ): Promise<void> {
    let current = record;
    while (!signal.aborted) {
      if (current.status === 'completed') {
        events.complete({
          analysisId: current.id,
          completedAt: current.completedAt ?? current.createdAt,
          reportUrl: `/api/v1/analyses/${current.id}`,
        });
        return;
      }
      if (current.status === 'failed' || current.status === 'cancelled') {
        events.error({
          code: current.status === 'cancelled' ? 'ANALYSIS_FAILED' : current.errorCode ?? 'ANALYSIS_FAILED',
          message: 'Analysis could not be completed.',
          retryable: false,
          stage: 'analysis_failed',
        });
        return;
      }
      try {
        await sleep(1_000, undefined, { signal });
      } catch {
        return;
      }
      const latest = await this.repository.findOwned(current.id, userId);
      if (!latest) {
        events.error({
          code: 'ANALYSIS_FAILED',
          message: 'Analysis could not be completed.',
          retryable: false,
          stage: 'analysis_failed',
        });
        return;
      }
      current = latest;
    }
  }

  async process(
    record: AnalysisRecord,
    userId: string,
    signal: AbortSignal,
    events: AnalysisEvents,
    requestId: string,
  ): Promise<void> {
    let activeSection: AnalysisSectionName | undefined;
    try {
      const report = await this.pipeline.run(record, signal, events, (section) => {
        activeSection = section;
      });
      if (signal.aborted) throw signal.reason;
      events.progress({ stage: 'persisting', progress: 97, message: 'Saving the completed report' });
      const completedAt = await this.repository.complete(record.id, userId, report, signal);
      events.complete({
        analysisId: record.id,
        completedAt,
        reportUrl: `/api/v1/analyses/${record.id}`,
      });
      this.notify((email) => this.mailer?.sendAnalysisCompleted?.(email, record.id), userId);
    } catch (error) {
      if (signal.aborted) {
        await this.persistCancellation(record, userId, requestId);
        return;
      }
      const failure = createFailure(error, activeSection);
      try {
        await this.repository.markFailed(record.id, userId, failure.code);
      } catch (persistenceError) {
        logger.error('analysis.failure_persistence_failed', {
          analysisId: record.id,
          requestId,
          errorName: persistenceError instanceof Error ? persistenceError.name : 'UnknownError',
        });
        throw new FailurePersistenceError();
      }
      events.error(failure);
      this.notify((email) => this.mailer?.sendAnalysisFailed?.(email, record.id, failure.code), userId);
    }
  }

  private async resolveHandle(userId: string, codeforcesUsername?: string): Promise<string> {
    if (codeforcesUsername) return codeforcesUsername;
    const saved = await this.repository.findSavedHandle?.(userId);
    if (!saved) {
      throw new HttpError(422, 'VALIDATION_ERROR', 'A Codeforces username is required.');
    }
    return saved;
  }

  private notify(send: (email: string) => Promise<void> | undefined, userId: string): void {
    void Promise.resolve().then(async () => {
      const email = await this.repository.findOwnerEmail?.(userId);
      if (email) await send(email);
    }).catch((error: unknown) => {
      logger.error('analysis.notification_failed', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  }

  private async persistCancellation(record: AnalysisRecord, userId: string, requestId: string): Promise<void> {
    try {
      await this.repository.markCancelled(record.id, userId);
    } catch (error) {
      logger.error('analysis.cancellation_persistence_failed', {
        analysisId: record.id,
        requestId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }
}

function createFailure(error: unknown, section?: AnalysisSectionName): AnalysisFailurePayload {
  const isAiError = error instanceof AIProviderError;
  const isCodeforcesError = error instanceof CodeforcesError;
  return {
    code: isAiError || isCodeforcesError ? error.code : 'ANALYSIS_FAILED',
    message: 'Analysis could not be completed.',
    retryable: isAiError ? error.retryable : isCodeforcesError ? error.status >= 500 : false,
    stage: section ? 'ai_section_failed' : 'analysis_failed',
    ...(section ? { section } : {}),
  };
}
