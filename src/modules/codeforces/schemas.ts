import { z } from 'zod';

const nonNegativeInteger = z.number().safe().int().nonnegative();
const positiveInteger = z.number().safe().int().positive();
const timestampSeconds = nonNegativeInteger.max(253_402_300_799);

export const CODEFORCES_VERDICTS = [
  'FAILED',
  'OK',
  'PARTIAL',
  'COMPILATION_ERROR',
  'RUNTIME_ERROR',
  'WRONG_ANSWER',
  'PRESENTATION_ERROR',
  'TIME_LIMIT_EXCEEDED',
  'MEMORY_LIMIT_EXCEEDED',
  'IDLENESS_LIMIT_EXCEEDED',
  'SECURITY_VIOLATED',
  'CRASHED',
  'INPUT_PREPARATION_CRASHED',
  'CHALLENGED',
  'SKIPPED',
  'TESTING',
  'REJECTED',
] as const;

const problemSchema = z.object({
  contestId: positiveInteger.optional(),
  index: z.string().optional(),
  rating: positiveInteger.optional(),
  tags: z.array(z.string()).optional(),
}).passthrough();

export const codeforcesUserSchema = z.object({
  handle: z.string().trim().min(1),
  rank: z.string().nullable().optional(),
  maxRank: z.string().nullable().optional(),
  rating: z.number().safe().int().nullable().optional(),
  maxRating: z.number().safe().int().nullable().optional(),
  contribution: z.number().finite().nullable().optional(),
  friendOfCount: nonNegativeInteger.nullable().optional(),
  registrationTimeSeconds: timestampSeconds.nullable().optional(),
}).passthrough();

export const codeforcesRatingChangeSchema = z.object({
  contestId: positiveInteger,
  contestName: z.string().trim().min(1),
  rank: nonNegativeInteger.nullable().optional(),
  oldRating: z.number().safe().int(),
  newRating: z.number().safe().int(),
  ratingUpdateTimeSeconds: timestampSeconds,
}).passthrough();

export const codeforcesContestSchema = z.object({
  id: positiveInteger,
  name: z.string().trim().min(1),
  durationSeconds: nonNegativeInteger,
  startTimeSeconds: timestampSeconds.nullable().optional(),
  phase: z.string().nullable().optional(),
  type: z.string().nullable().optional(),
}).passthrough();

export const codeforcesSubmissionSchema = z.object({
  id: positiveInteger,
  contestId: positiveInteger.optional(),
  creationTimeSeconds: timestampSeconds,
  problem: problemSchema,
  author: z.object({
    participantType: z.string().nullable().optional(),
  }).passthrough().nullable().optional(),
  verdict: z.enum(CODEFORCES_VERDICTS).nullable().optional(),
  programmingLanguage: z.string().nullable().optional(),
}).passthrough();


const problemsetProblemSchema = z.object({
  contestId: positiveInteger.optional(),
  index: z.string().optional(),
  name: z.string().optional(),
  rating: z.number().safe().int().nullable().optional(),
  tags: z.array(z.string()).optional(),
}).passthrough();

const problemsetProblemStatisticSchema = z.object({
  contestId: positiveInteger.optional(),
  index: z.string().optional(),
  solvedCount: nonNegativeInteger.optional(),
}).passthrough();

export const codeforcesProblemsetSchema = z.object({
  problems: z.array(problemsetProblemSchema),
  problemStatistics: z.array(problemsetProblemStatisticSchema).optional(),
}).passthrough();

export type CodeforcesUser = z.infer<typeof codeforcesUserSchema>;
export type CodeforcesRatingChange = z.infer<typeof codeforcesRatingChangeSchema>;
export type CodeforcesSubmission = z.infer<typeof codeforcesSubmissionSchema>;
