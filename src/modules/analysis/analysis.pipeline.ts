import type { CodeforcesClient } from '../codeforces/codeforces.client';
import type {
  NormalizedProfile,
  NormalizedRatingChange,
  NormalizedSubmission,
} from '../codeforces/normalizer';
import { DeterministicAnalysisEngine } from './engine/analysis-engine';
import type { DeterministicAnalysis } from './engine/analysis.types';
import { HttpError } from '../../utils/application-error';
import { analysisReportV1Schema } from './engine/schemas/analysis-report.schema';
import type { AnalysisRecord } from './analysis.types';
import type { AnalysisEvents } from './analysis.events';
import { AnalysisSectionRunner, type AiInterpreterRun } from './analysis.section-runner';
import type { AnalysisSectionName } from '../ai/section-schemas';
import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';
import { applyAnalysisSelection } from './analysis.selection';
import type { ProblemRecommender } from '../recommendations/problem-recommender';
import type { RecommendedProblem } from '../recommendations/recommendation.selector';
import { logger } from '../../utils/logger';

const BASE_MESSAGES = {
  fetching: 'Fetching Codeforces activity',
  normalizing: 'Codeforces data normalized',
  calculating: 'Calculating deterministic metrics',
  validating: 'Validating the complete report',
};

export interface AnalysisPipelinePort {
  run(
    record: AnalysisRecord,
    signal: AbortSignal,
    events: Pick<AnalysisEvents, 'progress' | 'section'>,
    onSection: (section: AnalysisSectionName | undefined) => void,
    interpreters?: AiInterpreterRun,
  ): Promise<AnalysisReportV1>;
}

export class AnalysisPipeline implements AnalysisPipelinePort {
  private readonly now: () => Date;

  constructor(
    private readonly codeforces: CodeforcesClient,
    private readonly engine: DeterministicAnalysisEngine,
    private readonly sections: AnalysisSectionRunner,
    now: () => Date = () => new Date(),
    private readonly recommender?: ProblemRecommender,
  ) {
    this.now = now;
  }

  async run(
    record: AnalysisRecord,
    signal: AbortSignal,
    events: Pick<AnalysisEvents, 'progress' | 'section'>,
    onSection: (section: AnalysisSectionName | undefined) => void,
    interpreters?: AiInterpreterRun,
  ) {
    const calculated = await this.calculate(record.codeforcesUsername, record.selection, signal, events);
    const ai = await this.sections.run(calculated.deterministic, signal, events, onSection, interpreters);
    events.progress({ stage: 'validating_report', progress: 92, message: BASE_MESSAGES.validating });
    const report = analysisReportV1Schema.parse(buildReport(record, calculated, ai, this.now()));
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
        this.codeforces.getUserStatus(handle, fetchSignal),
      ]);
    } catch (error) {
      controller.abort(error);
      throw error;
    }
    if (signal.aborted) throw signal.reason;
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
    const deterministic = this.engine.analyze({ profile, ratingChanges, submissions });
    let recommendedProblems: RecommendedProblem[] = [];
    if (this.recommender) {
      try {
        recommendedProblems = await this.recommender.recommend(
          { profile, deterministic, submissions },
          signal,
        );
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        logger.warn('analysis.recommendations_unavailable', {
          errorName: error instanceof Error ? error.name : undefined,
          errorCode: error instanceof HttpError ? error.code : undefined,
        });
      }
    }
    return {
      deterministic,
      submissionsFetched: submissions.length,
      ratingChangesFetched: ratingChanges.length,
      recommendedProblems,
    };
  }
}

interface CalculatedAnalysis {
  deterministic: DeterministicAnalysis;
  submissionsFetched: number;
  ratingChangesFetched: number;
  recommendedProblems: RecommendedProblem[];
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
    recommendedProblems: calculated.recommendedProblems,
    interpretations: ai.interpretations,
  };
}
