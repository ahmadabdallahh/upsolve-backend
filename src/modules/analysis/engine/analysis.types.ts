import type {
  NormalizedProfile,
  NormalizedRatingChange,
  NormalizedSubmission,
} from '../../codeforces/normalizer';

export interface AnalysisEngineInput {
  profile: NormalizedProfile;
  submissions: NormalizedSubmission[];
  ratingChanges: NormalizedRatingChange[];
}

export interface AnalysisWindow {
  startAt: string | null;
  endAt: string | null;
}

export interface ActivityMetrics {
  submissionCount: number;
  acceptedSubmissionCount: number;
  failedSubmissionCount: number;
  unjudgedSubmissionCount: number;
  nonAcceptedSubmissionCount: number;
  uniqueProblemsAttempted: number;
  uniqueProblemsSolved: number;
  activeDays: number;
  observedDays: number;
  submissionAcceptanceRate: number | null;
  uniqueProblemSolveRate: number | null;
}

export interface PerformanceMetrics {
  averageAcceptedAttemptsPerSolvedProblem: number | null;
  medianAcceptedAttemptsPerSolvedProblem: number | null;
  averageSolveDurationSeconds: number | null;
  contestCount: number;
}

export interface TopicStatistic {
  tag: string;
  submissionCount: number;
  acceptedSubmissionCount: number;
  uniqueProblemsAttempted: number;
  uniqueProblemsSolved: number;
  solveRate: number | null;
}

export interface DifficultyStatistic {
  label: string;
  minRating: number | null;
  maxRatingExclusive: number | null;
  isUnrated: boolean;
  attemptedProblems: number;
  solvedProblems: number;
  solveRate: number | null;
}

export interface ConsistencyMetrics {
  activeDays: number;
  observedDays: number;
  longestActiveStreakDays: number;
  activeDayRatio: number | null;
  averageSubmissionsPerActiveDay: number | null;
  medianDaysBetweenActiveDays: number | null;
}

export interface LanguageStatistic {
  language: string;
  submissionCount: number;
  acceptedSubmissionCount: number;
  uniqueProblemsSolved: number;
  submissionAcceptanceRate: number | null;
}

export interface EvidenceSignal {
  tag: string;
  classification: 'relative_strength' | 'growth_area';
  evidence: {
    attemptedProblems: number;
    topicSolveRate: number;
    overallSolveRate: number | null;
    differenceFromOverall: number | null;
  };
}

export interface TopicStrengthEntry {
  tag: string;
  state: 'strong' | 'improving' | 'weak';
  solveRate: number | null;
  attemptedProblems: number;
  solvedProblems: number;
  recentAcceptanceRate: number | null;
  earlierAcceptanceRate: number | null;
  recentSubmissionCount: number;
  trendDelta: number | null;
}

export interface DeterministicAnalysis {
  analysisWindow: AnalysisWindow;
  profile: NormalizedProfile;
  activityMetrics: ActivityMetrics;
  performanceMetrics: PerformanceMetrics;
  topicStatistics: TopicStatistic[];
  topicStrengthMap?: TopicStrengthEntry[];
  difficultyStatistics: DifficultyStatistic[];
  consistencyMetrics: ConsistencyMetrics;
  languageStatistics: LanguageStatistic[];
  ratingProgression: Omit<NormalizedRatingChange, 'rank' | 'ratingUpdateTimeSeconds'>[];
  strengths: EvidenceSignal[];
  weaknesses: EvidenceSignal[];
}
