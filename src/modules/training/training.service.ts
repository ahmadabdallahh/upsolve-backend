import { randomUUID } from 'node:crypto';
import { HttpError, NotFoundError } from '../../utils/application-error';
import { logger } from '../../utils/logger';
import type { AnalysisReportV1 } from '../analysis/engine/schemas/analysis-report.schema';
import { parseStoredReport } from '../analysis/analysis-report-access';
import type { CodeforcesClient } from '../codeforces/codeforces.client';
import type { NormalizedProblem } from '../codeforces/normalizer';
import type { ProblemsetCache } from '../recommendations/problemset-cache';
import { selectWeakTags } from '../recommendations/recommendation.reason';
import {
  TRAINING_PLAN_TARGET_ITEMS,
  deriveMissedOpportunityPriorities,
  selectTrainingProblems,
} from './training.selector';
import type {
  TrainingPlan,
  TrainingPlanGenerator,
  TrainingPlanResult,
  TrainingRepository,
  TrainingSourceAnalysis,
  TrainingStats,
} from './training.types';

const GENERATION_TIMEOUT_MS = 120_000;
const GENERATION_LEASE_TTL_MS = 150_000;
const MAX_GENERATION_ATTEMPTS = 3;
const GENERATION_RETRY_BASE_MS = 60_000;
const GENERATION_RETRY_MAX_MS = 5 * 60_000;
const SYNC_COOLDOWN_MS = 30_000;
const SUMMARY_MAX_LENGTH = 1000;
const HISTORY_LIMIT = 12;
const WEEK_MS = 7 * 24 * 60 * 60_000;

const PRIORITY_RANK: Record<'low' | 'medium' | 'high', number> = {
  high: 0,
  medium: 1,
  low: 2,
};

interface GenerateOptions {
  forceRefresh?: boolean;
  signal?: AbortSignal;
  onlyIfNewer?: boolean;
  allowSameAnalysis?: boolean;
  mode?: 'manual' | 'auto';
}

export class TrainingService implements TrainingPlanGenerator {
  private readonly generationInFlight = new Set<string>();
  private readonly syncInFlight = new Map<string, Promise<TrainingPlanResult>>();

  constructor(
    private readonly repository: TrainingRepository,
    private readonly codeforces: Pick<CodeforcesClient, 'getUserStatus'>,
    private readonly problemset: ProblemsetCache,
    private readonly loadProblemset: (signal: AbortSignal) => Promise<NormalizedProblem[]>,
    private readonly now: () => Date = () => new Date(),
    private readonly refreshCodeforces?: Pick<CodeforcesClient, 'getUserStatus'>,
  ) {}

  async getPlan(userId: string): Promise<TrainingPlanResult> {
    const currentWeek = weekStartUtc(this.now());
    let [plan, completedWeeks, history] = await Promise.all([
      this.repository.findActivePlan(userId),
      this.repository.listCompletedWeeks(userId),
      this.repository.listHistory(userId, HISTORY_LIMIT),
    ]);
    if (plan && plan.weekStart < currentWeek && this.repository.archiveStalePlan) {
      await this.repository.archiveStalePlan(userId, currentWeek);
      plan = null;
      history = await this.repository.listHistory(userId, HISTORY_LIMIT);
    }
    return {
      plan,
      stats: computeTrainingStats(plan, completedWeeks, this.now()),
      history,
    };
  }

  async regenerate(userId: string, signal?: AbortSignal): Promise<TrainingPlanResult> {
    if (this.generationInFlight.has(userId)) {
      throw new HttpError(
        409,
        'TRAINING_GENERATION_IN_PROGRESS',
        'A training plan is already being generated.',
      );
    }
    this.generationInFlight.add(userId);
    const leaseToken = randomUUID();
    let leaseAcquired = false;
    try {
      leaseAcquired = await this.acquireGenerationLease(userId, leaseToken);
      if (!leaseAcquired) {
        throw new HttpError(
          409,
          'TRAINING_GENERATION_IN_PROGRESS',
          'A training plan is already being generated.',
        );
      }
      const savedHandle = await this.repository.findSavedHandle(userId);
      const analysis = await this.repository.findCompletedAnalysis(
        userId,
        undefined,
        savedHandle ?? undefined,
      );
      if (!analysis) {
        throw new HttpError(
          422,
          'TRAINING_ANALYSIS_REQUIRED',
          'Complete an analysis before generating a training plan.',
        );
      }
      await this.generateAndStore(userId, analysis, {
        forceRefresh: true,
        signal,
        onlyIfNewer: true,
        allowSameAnalysis: true,
        mode: 'manual',
      });
      return await this.getPlan(userId);
    } finally {
      if (leaseAcquired) await this.releaseGenerationLease(userId, leaseToken);
      this.generationInFlight.delete(userId);
    }
  }

  nextWeek(userId: string, signal?: AbortSignal): Promise<TrainingPlanResult> {
    // One-click rollover after a completed/expired week: archive the old plan and
    // rebuild the current week from the latest completed analysis.
    return this.regenerate(userId, signal);
  }

  async updateItem(
    userId: string,
    itemId: string,
    status: 'done' | 'skipped' | 'pending',
  ): Promise<TrainingPlanResult> {
    const plan = await this.repository.updateItemStatus(userId, itemId, status);
    if (!plan) throw new NotFoundError();
    return this.getPlan(userId);
  }

  syncPlan(userId: string, signal?: AbortSignal): Promise<TrainingPlanResult> {
    const existing = this.syncInFlight.get(userId);
    if (existing) return existing;
    const tracked = this.performSync(userId, signal).finally(() => {
      if (this.syncInFlight.get(userId) === tracked) this.syncInFlight.delete(userId);
    });
    this.syncInFlight.set(userId, tracked);
    return tracked;
  }

  private async performSync(
    userId: string,
    signal?: AbortSignal,
  ): Promise<TrainingPlanResult> {
    const plan = await this.repository.findActivePlan(userId);
    if (!plan) return this.getPlan(userId);
    if (plan.lastSyncedAt) {
      const lastSyncedMs = Date.parse(plan.lastSyncedAt);
      const age = this.now().getTime() - lastSyncedMs;
      if (Number.isFinite(age) && age >= 0 && age < SYNC_COOLDOWN_MS) {
        return this.getPlan(userId);
      }
    }
    const timeoutSignal = AbortSignal.timeout(GENERATION_TIMEOUT_MS);
    const combinedSignal = signal
      ? AbortSignal.any([timeoutSignal, signal])
      : timeoutSignal;
    let submissions;
    try {
      submissions = await this.codeforces.getUserStatus(plan.handle, combinedSignal);
    } catch (error) {
      const timedOut = timeoutSignal.aborted
        || combinedSignal.aborted
        || (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'));
      if (timedOut && !(error instanceof HttpError)) {
        throw new HttpError(504, 'CODEFORCES_TIMEOUT', 'Codeforces data could not be loaded in time.');
      }
      throw error;
    }
    const planCreatedSeconds = Math.floor(Date.parse(plan.createdAt) / 1000);
    const pendingIdentities = new Set(
      plan.items
        .filter((item) => item.status === 'pending')
        .map((item) => item.problemIdentity),
    );
    const earliest = new Map<string, number>();
    for (const submission of submissions) {
      if (submission.verdict !== 'accepted' || !submission.problemIdentity) continue;
      if (submission.creationTimeSeconds < planCreatedSeconds) continue;
      if (!pendingIdentities.has(submission.problemIdentity)) continue;
      const current = earliest.get(submission.problemIdentity);
      if (current === undefined || submission.creationTimeSeconds < current) {
        earliest.set(submission.problemIdentity, submission.creationTimeSeconds);
      }
    }
    await this.repository.markSynced(
      userId,
      plan.id,
      [...earliest.entries()].map(([problemIdentity, completedAtSeconds]) => ({
        problemIdentity,
        completedAtSeconds,
      })),
    );
    return this.getPlan(userId);
  }

  async generateForAnalysis(userId: string, analysisId: string): Promise<void> {
    if (this.repository.enqueueGenerationJob) {
      await this.repository.enqueueGenerationJob(userId, analysisId);
    }
    try {
      const outcome = await this.attemptAnalysisGeneration(userId, analysisId);
      if (outcome === 'busy' && this.repository.rescheduleGenerationJob) {
        await this.repository.rescheduleGenerationJob(
          userId,
          analysisId,
          0,
          new Date(this.now().getTime() + 30_000),
        );
      }
    } catch (error) {
      if (this.repository.completeGenerationJob || this.repository.rescheduleGenerationJob) {
        try {
          if (this.repository.completeGenerationJob && error instanceof NotFoundError) {
            await this.repository.completeGenerationJob(userId, analysisId);
          } else if (this.repository.rescheduleGenerationJob) {
            await this.repository.rescheduleGenerationJob(
              userId,
              analysisId,
              1,
              retryAt(this.now(), 1),
            );
          }
        } catch (scheduleError) {
          logger.warn('training.generation_retry_schedule_failed', {
            analysisId,
            errorName: scheduleError instanceof Error ? scheduleError.name : 'UnknownError',
          });
        }
      }
      throw error;
    }
  }

  async drainPendingGenerations(limit = 5): Promise<number> {
    if (!this.repository.claimDueGenerationJobs) return 0;
    const batchToken = randomUUID();
    const jobs = await this.repository.claimDueGenerationJobs(
      limit,
      batchToken,
      this.now(),
    );
    let processed = 0;
    for (const job of jobs) {
      processed += 1;
      const claimToken = job.claimToken ?? batchToken;
      try {
        const outcome = await this.attemptAnalysisGeneration(
          job.userId,
          job.analysisId,
          claimToken,
        );
        if (outcome === 'busy') {
          // Busy/lease contention is not a failure; keep the same failure count.
          if (job.attempts >= MAX_GENERATION_ATTEMPTS) {
            await this.completeGenerationJob(job.userId, job.analysisId, claimToken);
          } else if (this.repository.rescheduleGenerationJob) {
            await this.repository.rescheduleGenerationJob(
              job.userId,
              job.analysisId,
              job.attempts,
              new Date(this.now().getTime() + 30_000),
              claimToken,
            );
          }
        }
      } catch (error) {
        logger.warn('training.generation_job_failed', {
          analysisId: job.analysisId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
        const failedAttempts = job.attempts + 1;
        if (this.repository.completeGenerationJob && failedAttempts >= MAX_GENERATION_ATTEMPTS) {
          await this.completeGenerationJob(job.userId, job.analysisId, claimToken);
        } else if (this.repository.rescheduleGenerationJob) {
          await this.repository.rescheduleGenerationJob(
            job.userId,
            job.analysisId,
            failedAttempts,
            retryAt(this.now(), failedAttempts),
            claimToken,
          );
        }
      }
    }
    return processed;
  }

  private async attemptAnalysisGeneration(
    userId: string,
    analysisId: string,
    claimToken?: string,
  ): Promise<'done' | 'busy'> {
    if (this.generationInFlight.has(userId)) {
      logger.warn('training.generation_in_progress', { analysisId });
      return 'busy';
    }
    this.generationInFlight.add(userId);
    const leaseToken = randomUUID();
    let leaseAcquired = false;
    try {
      leaseAcquired = await this.acquireGenerationLease(userId, leaseToken);
      if (!leaseAcquired) {
        logger.warn('training.generation_in_progress', { analysisId });
        return 'busy';
      }
      const analysis = await this.repository.findCompletedAnalysis(userId, analysisId);
      if (!analysis) throw new NotFoundError();
      const savedHandle = await this.repository.findSavedHandle(userId);
      if (
        savedHandle
        && analysis.codeforcesUsername.toLowerCase() !== savedHandle.toLowerCase()
      ) {
        logger.warn('training.plan_skipped_handle_mismatch', { analysisId });
        await this.completeGenerationJob(userId, analysisId, claimToken);
        return 'done';
      }
      await this.generateAndStore(userId, analysis, {
        onlyIfNewer: true,
        mode: 'auto',
      });
      await this.completeGenerationJob(userId, analysisId, claimToken);
      return 'done';
    } catch (error) {
      if (error instanceof NotFoundError) {
        await this.completeGenerationJob(userId, analysisId, claimToken);
      }
      throw error;
    } finally {
      if (leaseAcquired) await this.releaseGenerationLease(userId, leaseToken);
      this.generationInFlight.delete(userId);
    }
  }

  private async completeGenerationJob(
    userId: string,
    analysisId: string,
    claimToken?: string,
  ): Promise<void> {
    if (!this.repository.completeGenerationJob) return;
    try {
      await this.repository.completeGenerationJob(userId, analysisId, claimToken);
    } catch (error) {
      logger.warn('training.generation_job_complete_failed', {
        analysisId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  private async acquireGenerationLease(userId: string, token: string): Promise<boolean> {
    if (!this.repository.acquireGenerationLease) return true;
    return this.repository.acquireGenerationLease(userId, token, GENERATION_LEASE_TTL_MS);
  }

  private async releaseGenerationLease(userId: string, token: string): Promise<void> {
    if (!this.repository.releaseGenerationLease) return;
    try {
      await this.repository.releaseGenerationLease(userId, token);
    } catch (error) {
      logger.warn('training.generation_lease_release_failed', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  private async generateAndStore(
    userId: string,
    analysis: TrainingSourceAnalysis,
    options: GenerateOptions = {},
  ): Promise<void> {
    const report = parseStoredReport(analysis.fullContent);
    const fetchHandle = report.profile.handle || analysis.codeforcesUsername;
    const timeoutSignal = AbortSignal.timeout(GENERATION_TIMEOUT_MS);
    const signal = options.signal
      ? AbortSignal.any([timeoutSignal, options.signal])
      : timeoutSignal;
    const fetchController = new AbortController();
    const fetchSignal = AbortSignal.any([signal, fetchController.signal]);
    const statusClient = options.forceRefresh && this.refreshCodeforces
      ? this.refreshCodeforces
      : this.codeforces;
    let submissions;
    let catalog;
    try {
      [submissions, catalog] = await Promise.all([
        statusClient.getUserStatus(fetchHandle, fetchSignal),
        this.problemset.load(this.loadProblemset, fetchSignal),
      ]).catch((error: unknown) => {
        fetchController.abort(error);
        throw error;
      });
    } catch (error) {
      const timedOut = timeoutSignal.aborted
        || signal.aborted
        || (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'));
      if (timedOut && !(error instanceof HttpError)) {
        throw new HttpError(504, 'CODEFORCES_TIMEOUT', 'Codeforces data could not be loaded in time.');
      }
      throw error;
    }
    const selected = selectTrainingProblems({
      report,
      submissions,
      catalog,
      missedOpportunities: deriveMissedOpportunityPriorities(report, submissions),
    });
    if (selected.length < TRAINING_PLAN_TARGET_ITEMS) {
      if (options.mode === 'manual') {
        throw new HttpError(
          422,
          'TRAINING_INSUFFICIENT_PROBLEMS',
          'Not enough unsolved problems are available to build a training plan.',
        );
      }
      logger.warn('training.plan_skipped_insufficient_problems', {
        analysisId: analysis.id,
        selectedCount: selected.length,
      });
      return;
    }
    const input = {
      userId,
      analysisId: analysis.id,
      handle: analysis.codeforcesUsername,
      weekStart: weekStartUtc(this.now()),
      summary: buildTrainingSummary(report),
      items: selected.map((item) => ({
        problemIdentity: item.problemIdentity,
        contestId: item.contestId,
        problemIndex: item.problemIndex,
        title: item.title,
        rating: item.rating,
        tags: item.tags,
        reason: item.reason,
        origin: item.origin,
      })),
    };
    if (options.onlyIfNewer) {
      await this.repository.createActivePlan(input, {
        onlyIfNewer: true,
        ...(options.allowSameAnalysis ? { allowSameAnalysis: true } : {}),
      });
    } else {
      await this.repository.createActivePlan(input);
    }
  }
}

export function buildTrainingSummary(report: AnalysisReportV1): string {
  const items = report.interpretations.recommendations.items;
  if (items.length > 0) {
    const top = items
      .map((item, index) => ({ item, index }))
      .sort((left, right) =>
        PRIORITY_RANK[left.item.priority] - PRIORITY_RANK[right.item.priority]
        || left.index - right.index)
      .slice(0, 2)
      .map(({ item }) => `${item.title}: ${item.rationale || item.action}`);
    return plainText(top.join(' ')).slice(0, SUMMARY_MAX_LENGTH);
  }
  const weakTags = selectWeakTags(report);
  if (weakTags.length > 0) {
    return plainText(`Weekly focus: ${weakTags.join(', ')}.`).slice(0, SUMMARY_MAX_LENGTH);
  }
  return 'Weekly training plan.';
}

function plainText(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function weekStartUtc(date: Date): string {
  const day = date.getUTCDay();
  const offset = (day + 6) % 7;
  const monday = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() - offset,
  );
  return new Date(monday).toISOString().slice(0, 10);
}

export function computeTrainingStats(
  plan: TrainingPlan | null,
  completedWeeks: string[],
  now: Date,
): TrainingStats {
  const items = plan?.items ?? [];
  const doneItems = items.filter((item) => item.status === 'done').length;
  const skippedItems = items.filter((item) => item.status === 'skipped').length;
  const pendingItems = items.filter((item) => item.status === 'pending').length;
  const totalItems = items.length;
  return {
    totalItems,
    doneItems,
    skippedItems,
    pendingItems,
    completionRatio: totalItems > 0 ? doneItems / totalItems : 0,
    weeklyStreak: computeWeeklyStreak(completedWeeks, now),
  };
}

function computeWeeklyStreak(completedWeeks: string[], now: Date): number {
  const doneWeeks = new Set(completedWeeks);
  let cursor = weekStartMs(weekStartUtc(now));
  if (!doneWeeks.has(formatUtcDate(cursor))) cursor -= WEEK_MS;
  let streak = 0;
  while (doneWeeks.has(formatUtcDate(cursor))) {
    streak += 1;
    cursor -= WEEK_MS;
  }
  return streak;
}

function retryAt(now: Date, attempts: number): Date {
  const delay = Math.min(
    GENERATION_RETRY_MAX_MS,
    GENERATION_RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1),
  );
  return new Date(now.getTime() + delay);
}

function weekStartMs(weekStart: string): number {
  const [year, month, day] = weekStart.split('-').map(Number);
  return Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1);
}

function formatUtcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
