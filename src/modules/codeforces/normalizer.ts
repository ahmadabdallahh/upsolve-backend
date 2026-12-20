import {
  codeforcesContestSchema,
  codeforcesProblemsetSchema,
  codeforcesRatingChangeSchema,
  codeforcesSubmissionSchema,
  codeforcesUserSchema,
} from './schemas';

export type SubmissionVerdict = 'accepted' | 'failed' | 'unjudged';

export interface NormalizedProfile {
  handle: string;
  rank: string | null;
  maxRank: string | null;
  rating: number | null;
  maxRating: number | null;
  contribution: number | null;
  friendOfCount: number | null;
  registrationTimeSeconds: number | null;
}

export interface NormalizedRatingChange {
  contestId: number;
  contestName: string;
  date: string;
  ratingUpdateTimeSeconds: number;
  ratingBefore: number;
  ratingAfter: number;
  change: number;
  rank: number | null;
}

export interface NormalizedContestMetadata {
  contestId: number;
  startTimeSeconds: number | null;
  durationSeconds: number;
}

export interface NormalizedIcpcContest {
  contestId: number;
  name: string;
  phase: string | null;
  startTimeSeconds: number | null;
  durationSeconds: number;
  url: string;
}

export interface NormalizedSubmission {
  id: number;
  creationTimeSeconds: number;
  contestId: number | null;
  problemIndex: string | null;
  problemIdentity: string | null;
  rating: number | null;
  tags: string[];
  verdict: SubmissionVerdict;
  language: string | null;
  participantType: string | null;
}


export interface NormalizedProblem {
  contestId: number;
  index: string;
  identity: string;
  title: string;
  rating: number | null;
  tags: string[];
  solvedCount: number | null;
}

export function normalizeProfile(input: unknown): NormalizedProfile {
  const user = codeforcesUserSchema.parse(input);
  return {
    handle: user.handle,
    rank: user.rank ?? null,
    maxRank: user.maxRank ?? null,
    rating: user.rating ?? null,
    maxRating: user.maxRating ?? null,
    contribution: user.contribution ?? null,
    friendOfCount: user.friendOfCount ?? null,
    registrationTimeSeconds: user.registrationTimeSeconds ?? null,
  };
}

export function normalizeRatingChange(input: unknown): NormalizedRatingChange {
  const change = codeforcesRatingChangeSchema.parse(input);
  return {
    contestId: change.contestId,
    contestName: change.contestName,
    date: new Date(change.ratingUpdateTimeSeconds * 1000).toISOString(),
    ratingUpdateTimeSeconds: change.ratingUpdateTimeSeconds,
    ratingBefore: change.oldRating,
    ratingAfter: change.newRating,
    change: change.newRating - change.oldRating,
    rank: change.rank ?? null,
  };
}

export function normalizeContestMetadata(input: unknown): NormalizedContestMetadata {
  const contest = codeforcesContestSchema.parse(input);
  return {
    contestId: contest.id,
    startTimeSeconds: contest.startTimeSeconds ?? null,
    durationSeconds: contest.durationSeconds,
  };
}

export function normalizeIcpcContest(input: unknown): NormalizedIcpcContest {
  const contest = codeforcesContestSchema.parse(input);
  return {
    contestId: contest.id,
    name: contest.name,
    phase: normalizeOptionalText(contest.phase),
    startTimeSeconds: contest.startTimeSeconds ?? null,
    durationSeconds: contest.durationSeconds,
    url: `https://codeforces.com/gym/${contest.id}`,
  };
}

export function normalizeSubmission(input: unknown): NormalizedSubmission {
  const submission = codeforcesSubmissionSchema.parse(input);
  const contestId = submission.problem.contestId ?? submission.contestId ?? null;
  const problemIndex = normalizeOptionalText(submission.problem.index);

  return {
    id: submission.id,
    creationTimeSeconds: submission.creationTimeSeconds,
    contestId,
    problemIndex,
    problemIdentity: contestId !== null && problemIndex !== null
      ? `${contestId}:${problemIndex}`
      : null,
    rating: submission.problem.rating ?? null,
    tags: normalizeTags(submission.problem.tags ?? []),
    verdict: normalizeVerdict(submission.verdict),
    language: normalizeOptionalText(submission.programmingLanguage),
    participantType: normalizeOptionalText(submission.author?.participantType),
  };
}


export function normalizeProblemset(input: unknown): NormalizedProblem[] {
  const problemset = codeforcesProblemsetSchema.parse(input);
  const statistics = new Map<string, number>();
  for (const statistic of problemset.problemStatistics ?? []) {
    const index = statistic.index?.trim();
    if (statistic.contestId === undefined || !index || statistic.solvedCount === undefined) continue;
    statistics.set(`${statistic.contestId}:${index}`, statistic.solvedCount);
  }

  const normalized: NormalizedProblem[] = [];
  for (const problem of problemset.problems) {
    const contestId = problem.contestId;
    const index = problem.index?.trim() ?? '';
    const title = problem.name?.trim() ?? '';
    if (contestId === undefined || !index || !title) continue;
    const identity = `${contestId}:${index}`;
    const rating = problem.rating !== undefined && problem.rating !== null && problem.rating > 0
      ? problem.rating
      : null;
    normalized.push({
      contestId,
      index,
      identity,
      title,
      rating,
      tags: normalizeTags(problem.tags ?? []),
      solvedCount: statistics.get(identity) ?? null,
    });
  }
  return normalized;
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function normalizeTags(tags: string[]): string[] {
  return [...new Set(tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean))]
    .sort()
    .slice(0, 20);
}

function normalizeVerdict(verdict: string | null | undefined): SubmissionVerdict {
  if (verdict === 'OK') return 'accepted';
  return verdict ? 'failed' : 'unjudged';
}
