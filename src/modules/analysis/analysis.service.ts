import { ConflictError, HttpError, NotFoundError } from '../../utils/application-error';
import { logger } from '../../utils/logger';
import type { AnalysisSectionName } from '../ai/section-schemas';
import type { AiRunSelection } from '../ai/ai-settings.service';
import type { AiInterpreterResolver } from '../ai/ai-interpreter-factory';
import type { MailDelivery } from '../mail/mail.types';
import type { AnalysisEvents } from './analysis.events';
import { NOOP_ANALYSIS_EVENTS } from './analysis.events';
import type { AnalysisPipelinePort } from './analysis.pipeline';
import type { CreateAnalysisResult, AnalysisRecord, AnalysisRepository } from './analysis.types';
import type { AnalysisSelection } from './analysis.selection';
import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';
import { replayAnalysis } from './analysis.replay';
import { toAnalysisFailure } from './analysis.failure';
import { AnalysisNotifier } from './analysis.notifications';
import { FailurePersistenceError } from './streaming/analysis-failure';

export class AnalysisService {
  private readonly controllers = new Map<string, AbortController>();
  private readonly notifier: AnalysisNotifier;

  constructor(
    private readonly repository: AnalysisRepository,
    private readonly pipeline: AnalysisPipelinePort,
    mailer: MailDelivery,
    private readonly aiResolver?: AiInterpreterResolver,
  ) {
    this.notifier = new AnalysisNotifier(repository, mailer);
  }

  async create(
    userId: string,
    codeforcesUsername?: string,
    idempotencyKey?: string,
    selection?: AnalysisSelection,
  ): Promise<CreateAnalysisResult> {
    const handle = await this.resolveHandle(userId, codeforcesUsername);
    const result = selection === undefined
      ? await this.repository.createAndStart(userId, handle, idempotencyKey)
      : await this.repository.createAndStart(userId, handle, idempotencyKey, selection);
    if (!result) {
      throw new HttpError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email before creating an analysis.');
    }
    if (result.record.codeforcesUsername !== handle) {
      throw new ConflictError('IDEMPOTENCY_CONFLICT', 'That Idempotency-Key was used for a different request.');
    }
    return result;
  }

  async retry(userId: string, analysisId: string, idempotencyKey?: string): Promise<CreateAnalysisResult> {
    const original = await this.repository.findOwned(analysisId, userId);
    if (!original) throw new NotFoundError();
    if (original.status !== 'failed' && original.status !== 'cancelled') {
      throw new ConflictError('ANALYSIS_NOT_RETRYABLE', 'Only failed or cancelled analyses can be retried.');
    }
    const result = await this.repository.createRetry(userId, original, idempotencyKey);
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
    const result = await this.repository.cancelActive(analysisId, userId);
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

  async resume(record: AnalysisRecord): Promise<void> {
    const controller = new AbortController();
    this.registerController(record.id, controller);
    try {
      await this.process(record, record.userId, controller.signal, NOOP_ANALYSIS_EVENTS, 'server_recovery');
    } finally {
      this.unregisterController(record.id, controller);
    }
  }

  replay(record: AnalysisRecord, userId: string, signal: AbortSignal, events: AnalysisEvents): Promise<void> {
    return replayAnalysis(record, userId, signal, events, this.repository);
  }

  async process(
    record: AnalysisRecord,
    userId: string,
    signal: AbortSignal,
    events: AnalysisEvents,
    requestId: string,
    selection?: AiRunSelection,
  ): Promise<void> {
    let activeSection: AnalysisSectionName | undefined;
    try {
      const interpreters = this.aiResolver
        ? await this.aiResolver.resolve(userId, selection)
        : undefined;
      const report = await this.pipeline.run(record, signal, events, (section) => {
        activeSection = section;
      }, interpreters);
      if (signal.aborted) throw signal.reason;
      await this.persistCompletion(record, userId, signal, events, report);
    } catch (error) {
      await this.handleFailure(record, userId, signal, events, requestId, error, activeSection);
    }
  }

  private async persistCompletion(
    record: AnalysisRecord,
    userId: string,
    signal: AbortSignal,
    events: AnalysisEvents,
    report: AnalysisReportV1,
  ): Promise<void> {
    events.progress({ stage: 'persisting', progress: 97, message: 'Saving the completed report' });
    const completedAt = await this.repository.complete(record.id, userId, report, signal);
    events.complete({ analysisId: record.id, completedAt, reportUrl: `/api/v1/analyses/${record.id}` });
    this.notifier.completed(record.id, userId);
  }

  private async handleFailure(
    record: AnalysisRecord,
    userId: string,
    signal: AbortSignal,
    events: AnalysisEvents,
    requestId: string,
    error: unknown,
    activeSection?: AnalysisSectionName,
  ): Promise<void> {
    if (signal.aborted) {
      await this.persistCancellation(record, userId, requestId);
      events.error({
        code: 'ANALYSIS_CANCELLED',
        message: 'Analysis was cancelled.',
        retryable: false,
        stage: 'analysis_failed',
      });
      this.notifier.failed(record.id, userId, 'ANALYSIS_CANCELLED');
      return;
    }
    const failure = toAnalysisFailure(error, activeSection);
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
    this.notifier.failed(record.id, userId, failure.code);
  }

  private async resolveHandle(userId: string, codeforcesUsername?: string): Promise<string> {
    if (codeforcesUsername) return codeforcesUsername;
    const saved = await this.repository.findSavedHandle(userId);
    if (!saved) {
      throw new HttpError(422, 'VALIDATION_ERROR', 'A Codeforces username is required.');
    }
    return saved;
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
