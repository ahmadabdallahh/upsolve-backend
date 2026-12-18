import { z } from 'zod';
import { validateDeterministicAnalysis } from './deterministic-analysis.validation';

const count = z.number().safe().int().nonnegative();
const finite = z.number().finite();
const ratio = finite.min(0).max(1).nullable();
const timestamp = z.string().datetime({ offset: true });

const profileSchema = z.strictObject({
  handle: z.string().trim().min(1),
  rank: z.string().nullable(),
  maxRank: z.string().nullable(),
  rating: finite.nullable(),
  maxRating: finite.nullable(),
  contribution: finite.nullable(),
  friendOfCount: count.nullable(),
  registrationTimeSeconds: count.nullable(),
});

const activitySchema = z.strictObject({
  submissionCount: count,
  acceptedSubmissionCount: count,
  failedSubmissionCount: count,
  unjudgedSubmissionCount: count,
  nonAcceptedSubmissionCount: count,
  uniqueProblemsAttempted: count,
  uniqueProblemsSolved: count,
  activeDays: count,
  observedDays: count,
  submissionAcceptanceRate: ratio,
  uniqueProblemSolveRate: ratio,
});

const performanceSchema = z.strictObject({
  averageAcceptedAttemptsPerSolvedProblem: finite.min(1).nullable(),
  medianAcceptedAttemptsPerSolvedProblem: finite.min(1).nullable(),
  averageSolveDurationSeconds: finite.min(0).nullable(),
  contestCount: count,
});

const topicSchema = z.strictObject({
  tag: z.string().trim().min(1),
  submissionCount: count,
  acceptedSubmissionCount: count,
  uniqueProblemsAttempted: count,
  uniqueProblemsSolved: count,
  solveRate: ratio,
});

const difficultySchema = z.strictObject({
  label: z.string().trim().min(1),
  minRating: count.nullable(),
  maxRatingExclusive: count.nullable(),
  isUnrated: z.boolean(),
  attemptedProblems: count,
  solvedProblems: count,
  solveRate: ratio,
});

const consistencySchema = z.strictObject({
  activeDays: count,
  observedDays: count,
  longestActiveStreakDays: count,
  activeDayRatio: ratio,
  averageSubmissionsPerActiveDay: finite.min(0).nullable(),
  medianDaysBetweenActiveDays: finite.min(0).nullable(),
});

const languageSchema = z.strictObject({
  language: z.string().trim().min(1),
  submissionCount: count,
  acceptedSubmissionCount: count,
  uniqueProblemsSolved: count,
  submissionAcceptanceRate: ratio,
});

const ratingPointSchema = z.strictObject({
  contestId: count,
  contestName: z.string().trim().min(1),
  date: timestamp,
  ratingBefore: count,
  ratingAfter: count,
  change: z.number().safe().int(),
});

const evidenceSignalSchema = z.strictObject({
  tag: z.string().trim().min(1),
  classification: z.enum(['relative_strength', 'growth_area']),
  evidence: z.strictObject({
    attemptedProblems: count,
    topicSolveRate: finite.min(0).max(1),
    overallSolveRate: finite.min(0).max(1).nullable(),
    differenceFromOverall: finite.min(-1).max(1).nullable(),
  }),
});

export const topicStrengthEntrySchema = z.strictObject({
  tag: z.string().trim().min(1),
  state: z.enum(['strong', 'improving', 'weak']),
  solveRate: ratio,
  attemptedProblems: count,
  solvedProblems: count,
  recentAcceptanceRate: ratio,
  earlierAcceptanceRate: ratio,
  recentSubmissionCount: count,
  trendDelta: finite.min(-1).max(1).nullable(),
});

export const deterministicAnalysisFieldsSchema = z.strictObject({
  analysisWindow: z.strictObject({
    startAt: timestamp.nullable(),
    endAt: timestamp.nullable(),
  }),
  profile: profileSchema,
  activityMetrics: activitySchema,
  performanceMetrics: performanceSchema,
  topicStatistics: z.array(topicSchema),
  topicStrengthMap: z.array(topicStrengthEntrySchema).optional(),
  difficultyStatistics: z.array(difficultySchema),
  consistencyMetrics: consistencySchema,
  languageStatistics: z.array(languageSchema),
  ratingProgression: z.array(ratingPointSchema),
  strengths: z.array(evidenceSignalSchema),
  weaknesses: z.array(evidenceSignalSchema),
});

export const deterministicAnalysisSchema = deterministicAnalysisFieldsSchema.superRefine(validateDeterministicAnalysis);

export type DeterministicAnalysisReport = z.infer<typeof deterministicAnalysisSchema>;
