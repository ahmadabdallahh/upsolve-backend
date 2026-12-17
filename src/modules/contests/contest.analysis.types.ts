import type {
  NormalizedContestMetadata,
  NormalizedRatingChange,
  NormalizedSubmission,
} from '../codeforces/normalizer';

export type ContestWindowSource = 'contest_metadata' | 'rating_update_cutoff';
export type ContestProblemStatus = 'solved_in_contest' | 'upsolved' | 'unsolved';
export type MissedOpportunityPriority = 'high' | 'medium';

export interface ContestVerdictCounts {
  accepted: number;
  failed: number;
  unjudged: number;
}

export interface ContestProblemAnalysis {
  problemIdentity: string;
  problemIndex: string;
  rating: number | null;
  tags: string[];
  status: ContestProblemStatus;
  attemptedInContest: boolean;
  solvedInContest: boolean;
  missedOpportunity: boolean;
  priority: MissedOpportunityPriority | null;
  wrongAttempts: number;
  verdictCounts: ContestVerdictCounts;
  firstAttemptAt: string;
  lastAttemptAt: string;
  firstAcceptedAt: string | null;
  solveDurationSeconds: number | null;
}

export interface ContestMissedOpportunity {
  problemIdentity: string;
  problemIndex: string;
  rating: number | null;
  tags: string[];
  priority: MissedOpportunityPriority;
  wrongAttempts: number;
  firstAttemptAt: string;
  lastAttemptAt: string;
  upsolved: boolean;
  firstAcceptedAt: string | null;
}

export interface ContestAnalysisSummary {
  attemptedProblems: number;
  solvedProblems: number;
  missedOpportunityCount: number;
  highPriorityMissedCount: number;
  mediumPriorityMissedCount: number;
  upsolvedProblems: number;
  stillUnsolvedProblems: number;
  submissionCount: number;
  failedSubmissionCount: number;
  acceptanceRate: number | null;
  solveRate: number | null;
  averageSolveDurationSeconds: number | null;
  medianSolveDurationSeconds: number | null;
}

export interface ContestAnalysisDetail {
  contestId: number;
  contestName: string;
  date: string;
  ratingBefore: number;
  ratingAfter: number;
  ratingChange: number;
  rank: number | null;
  startAt: string | null;
  durationSeconds: number | null;
  windowSource: ContestWindowSource;
  summary: ContestAnalysisSummary;
  problems: ContestProblemAnalysis[];
  missedOpportunities: ContestMissedOpportunity[];
}

export interface ContestListItem {
  contestId: number;
  contestName: string;
  date: string;
  ratingBefore: number;
  ratingAfter: number;
  ratingChange: number;
  rank: number | null;
  windowSource: ContestWindowSource;
  attemptedProblems: number;
  solvedProblems: number;
  upsolvedProblems: number;
  stillUnsolvedProblems: number;
  missedOpportunityCount: number;
  highPriorityMissedCount: number;
  mediumPriorityMissedCount: number;
  submissionCount: number;
  failedSubmissionCount: number;
}

export interface ContestAnalysisInput {
  ratingChange: NormalizedRatingChange;
  submissions: NormalizedSubmission[];
  metadata?: NormalizedContestMetadata;
}

export interface ContestListResult {
  handle: string;
  contests: ContestListItem[];
  nextCursor: string | null;
}

export interface ContestDetailResult {
  handle: string;
  contest: ContestAnalysisDetail;
}
