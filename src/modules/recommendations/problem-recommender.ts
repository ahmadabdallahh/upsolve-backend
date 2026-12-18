import type {
  NormalizedProblem,
  NormalizedProfile,
  NormalizedSubmission,
} from '../codeforces/normalizer';
import type { DeterministicAnalysis } from '../analysis/engine/analysis.types';
import type { ProblemsetCache } from './problemset-cache';
import {
  selectRecommendedProblems,
  type RecommendedProblem,
} from './recommendation.selector';

export interface RecommendProblemsInput {
  profile: NormalizedProfile;
  deterministic: DeterministicAnalysis;
  submissions: NormalizedSubmission[];
  solvedProblemIdentities?: Iterable<string>;
}

export interface ProblemRecommender {
  recommend(
    input: RecommendProblemsInput,
    signal: AbortSignal,
  ): Promise<RecommendedProblem[]>;
}

export class CodeforcesProblemRecommender implements ProblemRecommender {
  constructor(
    private readonly cache: ProblemsetCache,
    private readonly loadProblemset: (signal: AbortSignal) => Promise<NormalizedProblem[]>,
  ) {}

  async recommend(
    input: RecommendProblemsInput,
    signal: AbortSignal,
  ): Promise<RecommendedProblem[]> {
    const catalog = await this.cache.load(this.loadProblemset, signal);
    return selectRecommendedProblems({ ...input, catalog });
  }
}
