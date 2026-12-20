import type { CodeforcesClient } from '../codeforces/codeforces.client';
import type {
  NormalizedProfile,
  NormalizedRatingChange,
  NormalizedSubmission,
} from '../codeforces/normalizer';
import { DeterministicAnalysisEngine } from './engine/analysis-engine';
import type { DeterministicAnalysis } from './engine/analysis.types';
import type { AnalysisEngineInput } from './engine/analysis.types';
import { HttpError } from '../../utils/application-error';
import { analysisReportV1Schema } from './engine/schemas/analysis-report.schema';
import type { AnalysisRecord } from './analysis.types';
import type { AnalysisEvents } from './analysis.events';
import { AnalysisSectionRunner, type AiInterpreterRun } from './analysis.section-runner';
import type { AnalysisSectionName } from '../ai/section-schemas';
import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';
import { applyAnalysisSelection } from './analysis.selection';
import type { ProblemRecommender, RecommendProblemsInput } from '../recommendations/problem-recommender';
import type { RecommendedProblem } from '../recommendations/recommendation.selector';
import { logger } from '../../utils/logger';
import type { AnalysisSectionCheckpoint } from './analysis.checkpoint';

export const ANALYSIS_ENGINE_MAX_CONCURRENCY = 4;
export const ANALYSIS_MAX_SUBMISSION_PAGES = 6;

interface EngineWaiter {
  resolve: () => void;
  cleanup: () => void;
}

const BASE_MESSAGES = {
  fetching: 'Fetching Codeforces activity',
  normalizing: 'Codeforces data normalized',
  calculating: 'Calculating deterministic metrics',
  validating: 'Validating the complete report',
};

export interface AnalysisPipelineRunOptions {
  checkpoint?: AnalysisSectionCheckpoint;
  onCheckpoint?: (checkpoint: AnalysisSectionCheckpoint) => Promise<void> | void;
}

export interface AnalysisPipelinePort {
  run(
    record: AnalysisRecord,
    signal: AbortSignal,
    events: Pick<AnalysisEvents, 'progress' | 'section'>,
    onSection: (section: AnalysisSectionName | undefined) => void | Promise<void>,
    interpreters?: AiInterpreterRun,
    options?: AnalysisPipelineRunOptions,
  ): Promise<AnalysisReportV1>;
}

export class AnalysisPipeline implements AnalysisPipelinePort {
  private readonly now: () => Date;
  private activeEngines = 0;
  private readonly engineWaiters: EngineWaiter[] = [];
  private readonly maxConcurrentEngines: number;

  constructor(
    private readonly codeforces: CodeforcesClient,
    private readonly engine: DeterministicAnalysisEngine,
    private readonly sections: AnalysisSectionRunner,
    now: () => Date = () => new Date(),
    private readonly recommender?: ProblemRecommender,
    maxConcurrentEngines: number = ANALYSIS_ENGINE_MAX_CONCURRENCY,
  ) {
    this.now = now;
    this.maxConcurrentEngines = Math.max(1, maxConcurrentEngines);
  }

  async run(
    record: AnalysisRecord,
    signal: AbortSignal,
    events: Pick<AnalysisEvents, 'progress' | 'section'>,
    onSection: (section: AnalysisSectionName | undefined) => void | Promise<void>,
    interpreters?: AiInterpreterRun,
    options?: AnalysisPipelineRunOptions,
  ) {
    const calculated = await this.calculate(record.codeforcesUsername, record.selection, signal, events);
    signal.throwIfAborted();
    const recommendations = calculated.recommendations;
    const ai = await this.sections.run(
      calculated.deterministic,
      signal,
      events,
      onSection,
      interpreters,
      options ? { initial: options.checkpoint, onCheckpoint: options.onCheckpoint } : undefined,
    );
    const recommendedProblems = await recommendations;
    events.progress({ stage: 'validating_report', progress: 92, message: BASE_MESSAGES.validating });
    const report = analysisReportV1Schema.parse(
      buildReport(record, calculated, ai, recommendedProblems, this.now()),
    );
    return report;
  }

  private async calculate(
    handle: string,
    selection: AnalysisRecord['selection'],
    signal: AbortSignal,
    events: Pick<AnalysisEvents, 'progress'>,
  ): Promise<CalculatedAnalysis> {
    events.progress({ stage: 'fetching_codeforces', progress: 5, message: BASE_MESSAGES.fetching });
    const controller = new AbortController();
    const fetchSignal = AbortSignal.any([signal, controller.signal]);
    let profile: NormalizedProfile;
    let ratingChanges: NormalizedRatingChange[];
    let submissions: NormalizedSubmission[];
    try {
      [profile, ratingChanges, submissions] = await Promise.all([
        this.codeforces.getUserInfo(handle, fetchSignal),
        this.codeforces.getUserRating(handle, fetchSignal),
        this.codeforces.getUserStatus(handle, fetchSignal, {
          maxPages: ANALYSIS_MAX_SUBMISSION_PAGES,
        }),
      ]);
    } catch (error) {
      controller.abort(error);
      throw error;
    }
    if (signal.aborted) throw signal.reason;
    const solvedProblemIdentities = collectAcceptedIdentities(submissions);
    if (selection) {
      const selected = applyAnalysisSelection(selection, submissions, ratingChanges);
      submissions = selected.submissions;
      ratingChanges = selected.ratingChanges;
      if (submissions.length === 0) {
        throw new HttpError(
          422,
          'ANALYSIS_SELECTION_EMPTY',
          'The selected analysis scope contains no submissions.',
        );
      }
    }
    events.progress({ stage: 'normalizing', progress: 15, message: BASE_MESSAGES.normalizing });
    events.progress({ stage: 'calculating_metrics', progress: 25, message: BASE_MESSAGES.calculating });
    const deterministic = await this.runEngine(
      { profile, ratingChanges, submissions },
      signal,
    );
    const recommendations = this.startRecommendations(
      { profile, deterministic, submissions, solvedProblemIdentities },
      signal,
    );
    return {
      deterministic,
      submissionsFetched: submissions.length,
      ratingChangesFetched: ratingChanges.length,
      recommendations,
    };
  }

  private async runEngine(input: AnalysisEngineInput, signal: AbortSignal): Promise<DeterministicAnalysis> {
    await this.acquireEngine(signal);
    try {
      signal.throwIfAborted();
      if (typeof this.engine.analyzeAsync === 'function') {
        return await this.engine.analyzeAsync(input, { signal });
      }
      return this.engine.analyze(input);
    } finally {
      this.releaseEngine();
    }
  }

  private acquireEngine(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (this.activeEngines < this.maxConcurrentEngines) {
      this.activeEngines += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        const index = this.engineWaiters.indexOf(waiter);
        if (index >= 0) this.engineWaiters.splice(index, 1);
        cleanup();
        reject(signal.reason);
      };
      const cleanup = (): void => {
        signal.removeEventListener('abort', onAbort);
      };
      const waiter: EngineWaiter = {
        resolve: () => {
          cleanup();
          resolve();
        },
        cleanup,
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.engineWaiters.push(waiter);
    });
  }

  private releaseEngine(): void {
    const waiter = this.engineWaiters.shift();
    if (waiter) {
      waiter.resolve();
    } else {
      this.activeEngines = Math.max(0, this.activeEngines - 1);
    }
  }

  private startRecommendations(
    input: RecommendProblemsInput,
    signal: AbortSignal,
  ): Promise<RecommendedProblem[]> {
    if (!this.recommender) return Promise.resolve([]);

    let request: Promise<RecommendedProblem[]>;
    try {
      request = this.recommender.recommend(input, signal);
    } catch (error) {
      request = Promise.reject(error);
    }
    const result = request.then(undefined, (error: unknown) => {
      if (signal.aborted) throw signal.reason;
      logger.warn('analysis.recommendations_unavailable', {
        errorName: error instanceof Error ? error.name : undefined,
        errorCode: error instanceof HttpError ? error.code : undefined,
      });
      return [];
    });
    // Mark the abort rejection handled in case AI sections fail before this is awaited.
    void result.catch(() => undefined);
    return result;
  }
}

interface CalculatedAnalysis {
  deterministic: DeterministicAnalysis;
  submissionsFetched: number;
  ratingChangesFetched: number;
  recommendations: Promise<RecommendedProblem[]>;
}

function collectAcceptedIdentities(submissions: NormalizedSubmission[]): Set<string> {
  const identities = new Set<string>();
  for (const submission of submissions) {
    if (submission.verdict === 'accepted' && submission.problemIdentity) {
      identities.add(submission.problemIdentity);
    }
  }
  return identities;
}

function buildReport(
  record: AnalysisRecord,
  calculated: CalculatedAnalysis,
  ai: {
    interpretations: import('../ai/ai.types').AnalysisSections;
    provider: import('../ai/model-catalog').AiReportProvider;
    model: string;
    promptVersion: '1.1.0';
  },
  recommendedProblems: RecommendedProblem[],
  generatedAt: Date,
) {
  const { deterministic } = calculated;
  return {
    schemaVersion: '1.0.0',
    metadata: {
      analysisId: record.id,
      generatedAt: generatedAt.toISOString(),
      analysisWindow: deterministic.analysisWindow,
      ...(record.selection ? { selection: record.selection } : {}),
      source: {
        provider: 'codeforces',
        handle: deterministic.profile.handle,
        submissionsFetched: calculated.submissionsFetched,
        ratingChangesFetched: calculated.ratingChangesFetched,
      },
      metricVersion: '1.0.0',
      ai: { provider: ai.provider, model: ai.model, promptVersion: ai.promptVersion },
    },
    ...deterministic,
    recommendedProblems,
    interpretations: ai.interpretations,
  };
}
