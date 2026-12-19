import { HttpError, NotFoundError } from '../../utils/application-error';
import { logger } from '../../utils/logger';
import type { AnalysisReportV1 } from '../analysis/engine/schemas/analysis-report.schema';
import { parseStoredReport } from '../analysis/analysis-report-access';
import type { CodeforcesClient } from '../codeforces/codeforces.client';
import type { NormalizedProblem } from '../codeforces/normalizer';
import type { ProblemsetCache } from '../recommendations/problemset-cache';
import { selectWeakTags } from '../recommendations/recommendation.reason';
import { TRAINING_PLAN_TARGET_ITEMS, selectTrainingProblems } from './training.selector';
import type {
  TrainingPlan,
  TrainingPlanGenerator,
  TrainingPlanResult,
  TrainingRepository,
  TrainingSourceAnalysis,
  TrainingStats,
} from './training.types';

const GENERATION_TIMEOUT_MS = 120_000;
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
  mode?: 'manual' | 'auto';
}

export class TrainingService implements TrainingPlanGenerator {
  private readonly generationInFlight = new Set<string>();

  constructor(
    private readonly repository: TrainingRepository,
    private readonly codeforces: Pick<CodeforcesClient, 'getUserStatus'>,
    private readonly problemset: ProblemsetCache,
    private readonly loadProblemset: (signal: AbortSignal) => Promise<NormalizedProblem[]>,
    private readonly now: () => Date = () => new Date(),
    private readonly refreshCodeforces?: Pick<CodeforcesClient, 'getUserStatus'>,
  ) {}

  async getPlan(userId: string): Promise<TrainingPlanResult> {
    const [plan, completedWeeks, history] = await Promise.all([
      this.repository.findActivePlan(userId),
      this.repository.listCompletedWeeks(userId),
      this.repository.listHistory(userId, HISTORY_LIMIT),
    ]);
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
    try {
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
        onlyIfNewer: false,
        mode: 'manual',
      });
      return await this.getPlan(userId);
    } finally {
      this.generationInFlight.delete(userId);
    }
  }

  async updateItem(
    userId: string,
    itemId: string,
    status: 'done' | 'skipped',
  ): Promise<TrainingPlanResult> {
    const plan = await this.repository.updateItemStatus(userId, itemId, status);
    if (!plan) throw new NotFoundError();
    return this.getPlan(userId);
  }

  async syncPlan(userId: string): Promise<TrainingPlanResult> {
    const plan = await this.repository.findActivePlan(userId);
    if (!plan) return this.getPlan(userId);
    const signal = AbortSignal.timeout(GENERATION_TIMEOUT_MS);
    let submissions;
    try {
      submissions = await this.codeforces.getUserStatus(plan.handle, signal);
    } catch (error) {
      const timedOut = signal.aborted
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
    if (this.generationInFlight.has(userId)) {
      logger.warn('training.generation_in_progress', { analysisId });
      return;
    }
    this.generationInFlight.add(userId);
    try {
      const analysis = await this.repository.findCompletedAnalysis(userId, analysisId);
      if (!analysis) throw new NotFoundError();
      const savedHandle = await this.repository.findSavedHandle(userId);
      if (
        !savedHandle
        || analysis.codeforcesUsername.toLowerCase() !== savedHandle.toLowerCase()
      ) {
        logger.warn('training.plan_skipped_handle_mismatch', { analysisId });
        return;
      }
      await this.generateAndStore(userId, analysis, {
        onlyIfNewer: true,
        mode: 'auto',
      });
    } finally {
      this.generationInFlight.delete(userId);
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
    const selected = selectTrainingProblems({ report, submissions, catalog });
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
      })),
    };
    if (options.onlyIfNewer) await this.repository.createActivePlan(input, { onlyIfNewer: true });
    else await this.repository.createActivePlan(input);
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
    return top.join(' ').trim().slice(0, SUMMARY_MAX_LENGTH);
  }
  const weakTags = selectWeakTags(report);
  if (weakTags.length > 0) {
    return `Weekly focus: ${weakTags.join(', ')}.`.slice(0, SUMMARY_MAX_LENGTH);
  }
  return 'Weekly training plan.';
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

function weekStartMs(weekStart: string): number {
  const [year, month, day] = weekStart.split('-').map(Number);
  return Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1);
}

function formatUtcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
