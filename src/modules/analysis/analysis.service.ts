import { ConflictError, HttpError, NotFoundError } from '../../utils/application-error';
import { logger } from '../../utils/logger';
import type { AnalysisSectionName } from '../ai/section-schemas';
import type { TrainingPlanGenerator } from '../training/training.types';
import type { AiRunSelection } from '../ai/ai-settings.service';
import type { AiInterpreterResolver } from '../ai/ai-interpreter-factory';
import type { MailDelivery } from '../mail/mail.types';
import type { AnalysisEvents } from './analysis.events';
import { NOOP_ANALYSIS_EVENTS } from './analysis.events';
import type { AnalysisPipelinePort } from './analysis.pipeline';
import type { AnalysisSectionCheckpoint } from './analysis.checkpoint';
import type {
  CreateAnalysisOutcome,
  CreateAnalysisResult,
  AnalysisRecord,
  AnalysisRepository,
} from './analysis.types';
import type { AnalysisSelection } from './analysis.selection';
import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';
import { replayAnalysis } from './analysis.replay';
import { toAnalysisFailure } from './analysis.failure';
import { AnalysisNotifier } from './analysis.notifications';
import { FailurePersistenceError } from './streaming/analysis-failure';
import type { AnalysisFailurePayload } from './streaming/sse.types';

export const LEASE_HEARTBEAT_INTERVAL_MS = 60_000;
export const ANALYSIS_DEADLINE_MS = 180_000;
export const CODEFORCES_BUSY_MAX_ATTEMPTS = 3;
export const CODEFORCES_BUSY_BASE_DELAY_MS = 500;

export class AnalysisDeadlineError extends Error {
  constructor() {
    super('Analysis deadline exceeded.');
    this.name = 'AnalysisDeadlineError';
  }
}

export class AnalysisLeaseLostError extends Error {
  constructor() {
    super('Analysis lease was lost or cancelled.');
    this.name = 'AnalysisLeaseLostError';
  }
}

interface FailureContext {
  workSignal: AbortSignal;
  externalSignal: AbortSignal;
  deadlineExceeded: boolean;
}

export class AnalysisService {
  private readonly controllers = new Map<string, AbortController>();
  private readonly notifier: AnalysisNotifier;

  constructor(
    private readonly repository: AnalysisRepository,
    private readonly pipeline: AnalysisPipelinePort,
    mailer: MailDelivery,
    private readonly aiResolver?: AiInterpreterResolver,
    private readonly trainingGenerator?: TrainingPlanGenerator,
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
    const outcome = selection === undefined
      ? await this.repository.createAndStart(userId, handle, idempotencyKey)
      : await this.repository.createAndStart(userId, handle, idempotencyKey, selection);
    const result = this.unwrapOutcome(outcome);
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
    const outcome = await this.repository.createRetry(userId, original, idempotencyKey);
    const result = this.unwrapOutcome(outcome);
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

  async failSetup(
    record: AnalysisRecord,
    userId: string,
    requestId: string,
    error: unknown,
  ): Promise<void> {
    const signal = new AbortController().signal;
    await this.handleFailure(
      record,
      userId,
      { workSignal: signal, externalSignal: signal, deadlineExceeded: false },
      NOOP_ANALYSIS_EVENTS,
      requestId,
      error,
    );
  }

  replay(record: AnalysisRecord, userId: string, signal: AbortSignal, events: AnalysisEvents): Promise<void> {
    return replayAnalysis(record, userId, signal, events, this.repository);
  }

  async process(
    record: AnalysisRecord,
    userId: string,
    externalSignal: AbortSignal,
    events: AnalysisEvents,
    requestId: string,
    selection?: AiRunSelection,
  ): Promise<void> {
    let activeSection: AnalysisSectionName | undefined;
    let stopHeartbeat: (() => void) | undefined;
    let deadlineExceeded = false;
    const controller = new AbortController();
    const abortFromExternal = () => controller.abort(externalSignal.reason ?? new Error('Analysis aborted.'));
    if (externalSignal.aborted) abortFromExternal();
    else externalSignal.addEventListener('abort', abortFromExternal, { once: true });
    const deadlineTimer = setTimeout(() => {
      deadlineExceeded = true;
      controller.abort(new AnalysisDeadlineError());
    }, ANALYSIS_DEADLINE_MS);
    deadlineTimer.unref?.();
    const workSignal = controller.signal;
    const failContext: FailureContext = { workSignal, externalSignal, deadlineExceeded };
    const assertLease = async (): Promise<void> => {
      const renewLease = this.repository.renewLease;
      if (!renewLease) return;
      if (workSignal.aborted) throw workSignal.reason;
      const renewed = await renewLease.call(this.repository, record.id, userId);
      if (!renewed) {
        const error = new AnalysisLeaseLostError();
        controller.abort(error);
        throw error;
      }
    };
    try {
      if (workSignal.aborted) throw workSignal.reason;
      const latest = await this.repository.findOwned(record.id, userId);
      if (latest?.status === 'cancelled') {
        await this.emitCancelled(record, userId, events);
        return;
      }
      if (workSignal.aborted) throw workSignal.reason;
      stopHeartbeat = this.startLeaseHeartbeat(record, userId, () => {
        if (!controller.signal.aborted) controller.abort(new AnalysisLeaseLostError());
      });
      const checkpoint = checkpointForSelection(record.sectionCheckpoint ?? undefined, selection);
      const effectiveSelection = selection ?? checkpoint?.selection;
      const interpreters = this.aiResolver
        ? await this.aiResolver.resolve(userId, effectiveSelection)
        : undefined;
      if (workSignal.aborted) throw workSignal.reason;
      const onCheckpoint = this.repository.saveCheckpoint
        ? async (next: AnalysisSectionCheckpoint): Promise<void> => {
          const payload: AnalysisSectionCheckpoint = effectiveSelection && !next.selection
            ? { ...next, selection: effectiveSelection }
            : next;
          const saved = await this.repository.saveCheckpoint!.call(this.repository, record.id, userId, payload);
          if (!saved) {
            const error = new AnalysisLeaseLostError();
            controller.abort(error);
            throw error;
          }
        }
        : undefined;
      const onSection = async (section: AnalysisSectionName | undefined): Promise<void> => {
        if (!section) return;
        await assertLease();
        activeSection = section;
      };
      let report: AnalysisReportV1 | undefined;
      for (let attempt = 1; ; attempt += 1) {
        try {
          report = await this.pipeline.run(
            record,
            workSignal,
            events,
            onSection,
            interpreters,
            { checkpoint, onCheckpoint },
          );
          break;
        } catch (error) {
          if (
            !isCodeforcesBusy(error)
            || attempt >= CODEFORCES_BUSY_MAX_ATTEMPTS
            || workSignal.aborted
          ) {
            throw error;
          }
          logger.warn('analysis.codeforces_busy_retry', {
            analysisId: record.id,
            requestId,
            attempt,
          });
          activeSection = undefined;
          await abortableDelay(CODEFORCES_BUSY_BASE_DELAY_MS * 2 ** (attempt - 1), workSignal);
        }
      }
      if (workSignal.aborted) throw workSignal.reason;
      await assertLease();
      if (workSignal.aborted) throw workSignal.reason;
      await this.persistCompletion(record, userId, workSignal, events, report);
    } catch (error) {
      failContext.deadlineExceeded = deadlineExceeded;
      await this.handleFailure(record, userId, failContext, events, requestId, error, activeSection);
    } finally {
      clearTimeout(deadlineTimer);
      externalSignal.removeEventListener('abort', abortFromExternal);
      stopHeartbeat?.();
    }
  }

  private startLeaseHeartbeat(
    record: AnalysisRecord,
    userId: string,
    onLeaseLost: () => void,
  ): () => void {
    const renewLease = this.repository.renewLease;
    if (!renewLease) return () => undefined;
    let inFlight = false;
    let stopped = false;
    const timer = setInterval(() => {
      if (inFlight || stopped) return;
      inFlight = true;
      void Promise.resolve()
        .then(() => renewLease.call(this.repository, record.id, userId))
        .then((renewed) => {
          if (!renewed) {
            logger.warn('analysis.lease_renewal_lost', { analysisId: record.id });
            if (!stopped) onLeaseLost();
          }
        })
        .catch((error: unknown) => {
          logger.warn('analysis.lease_renewal_failed', {
            analysisId: record.id,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          });
        })
        .finally(() => {
          inFlight = false;
        });
    }, LEASE_HEARTBEAT_INTERVAL_MS);
    timer.unref?.();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  private unwrapOutcome(outcome: CreateAnalysisOutcome | null): CreateAnalysisResult {
    if (!outcome) {
      throw new HttpError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email before creating an analysis.');
    }
    if (outcome.outcome === 'unverified') {
      throw new HttpError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email before creating an analysis.');
    }
    if (outcome.outcome === 'state_conflict') {
      throw new ConflictError('ANALYSIS_STATE_CONFLICT', 'Analysis state changed before it could start.');
    }
    return { record: outcome.record, created: outcome.created };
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
    if (completedAt === null) {
      await this.emitCancelled(record, userId, events);
      return;
    }
    events.complete({ analysisId: record.id, completedAt, reportUrl: `/api/v1/analyses/${record.id}` });
    await this.notifier.completed(record.id, userId);
    if (this.trainingGenerator) {
      try {
        const task = this.trainingGenerator.generateForAnalysis(userId, record.id);
        void task.catch((error: unknown) => logTrainingFailure(record.id, error));
      } catch (error) {
        logTrainingFailure(record.id, error);
      }
    }
  }

  private async handleFailure(
    record: AnalysisRecord,
    userId: string,
    context: FailureContext,
    events: AnalysisEvents,
    requestId: string,
    error: unknown,
    activeSection?: AnalysisSectionName,
  ): Promise<void> {
    const { workSignal, externalSignal, deadlineExceeded } = context;
    const isDeadlineFailure = deadlineExceeded && !externalSignal.aborted && workSignal.aborted;
    if (workSignal.aborted && !isDeadlineFailure) {
      await this.persistCancellation(record, userId, requestId);
      await this.emitCancelled(record, userId, events);
      return;
    }
    const failure: AnalysisFailurePayload = isDeadlineFailure
      ? {
        code: 'ANALYSIS_TIMEOUT',
        message: 'Analysis could not be completed.',
        retryable: true,
        stage: activeSection ? 'ai_section_failed' : 'analysis_failed',
        ...(activeSection ? { section: activeSection } : {}),
      }
      : toAnalysisFailure(error, activeSection);
    let persisted = true;
    try {
      const updated = await this.repository.markFailed(record.id, userId, failure.code);
      if (updated === false) persisted = false;
    } catch (persistenceError) {
      logger.error('analysis.failure_persistence_failed', {
        analysisId: record.id,
        requestId,
        errorName: persistenceError instanceof Error ? persistenceError.name : 'UnknownError',
      });
      throw new FailurePersistenceError();
    }
    if (!persisted) {
      await this.emitCancelled(record, userId, events);
      return;
    }
    events.error(failure);
    await this.notifier.failed(record.id, userId, failure.code);
  }

  private async emitCancelled(record: AnalysisRecord, userId: string, events: AnalysisEvents): Promise<void> {
    events.error({
      code: 'ANALYSIS_CANCELLED',
      message: 'Analysis was cancelled.',
      retryable: false,
      stage: 'analysis_failed',
    });
    await this.notifier.failed(record.id, userId, 'ANALYSIS_CANCELLED');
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

function logTrainingFailure(analysisId: string, error: unknown): void {
  logger.warn('analysis.training_plan_failed', {
    analysisId,
    errorName: error instanceof Error ? error.name : 'UnknownError',
  });
}

function checkpointForSelection(
  checkpoint: AnalysisSectionCheckpoint | undefined,
  selection: AiRunSelection | undefined,
): AnalysisSectionCheckpoint | undefined {
  if (!checkpoint || !checkpoint.selection || !selection) return checkpoint;
  const same = checkpoint.selection.provider === selection.provider
    && checkpoint.selection.model === selection.model;
  return same ? checkpoint : undefined;
}


function isCodeforcesBusy(error: unknown): boolean {
  return error instanceof HttpError && error.code === 'CODEFORCES_BUSY';
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(signal.reason);
    };
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}
