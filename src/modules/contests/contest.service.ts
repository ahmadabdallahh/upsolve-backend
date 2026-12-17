import { z } from 'zod';
import { HttpError, NotFoundError } from '../../utils/application-error';
import { logger } from '../../utils/logger';
import type { CodeforcesClient } from '../codeforces/codeforces.client';
import type {
  NormalizedContestMetadata,
  NormalizedRatingChange,
  NormalizedSubmission,
} from '../codeforces/normalizer';
import type { UserRepository } from '../users/users.types';
import { ContestCache } from './contest-cache';
import type { HandleContestData } from './contest-cache';
import { analyzeContest, toContestListItem } from './contest.analysis';
import type {
  ContestDetailResult,
  ContestListResult,
} from './contest.analysis.types';

const cursorSchema = z.strictObject({
  ratingUpdateTimeSeconds: z.number().safe().int().nonnegative(),
  contestId: z.number().safe().int().positive(),
});

type ContestCursor = z.infer<typeof cursorSchema>;

export type ContestCodeforcesClient = Pick<
  CodeforcesClient,
  'getUserInfo' | 'getUserRating' | 'getUserStatus'
> & {
  getContestList(signal: AbortSignal): Promise<NormalizedContestMetadata[]>;
};

export interface ContestListOptions {
  handle?: string;
  limit: number;
  cursor?: string;
}

export interface ContestDetailOptions {
  handle?: string;
}

export class ContestService {
  constructor(
    private readonly codeforces: ContestCodeforcesClient,
    private readonly users: Pick<UserRepository, 'findById'>,
    private readonly cache: ContestCache = new ContestCache(),
  ) {}

  async list(
    userId: string,
    options: ContestListOptions,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<ContestListResult> {
    const cursor = options.cursor ? decodeCursor(options.cursor) : undefined;
    const handle = await this.resolveHandle(userId, options.handle);
    const [data, metadata] = await Promise.all([
      this.loadHandleData(handle, signal),
      this.loadMetadata(signal),
    ]);
    const sorted = [...data.ratingChanges].sort(compareRatingChanges);
    const remaining = cursor
      ? sorted.filter((change) => isAfterCursor(change, cursor))
      : sorted;
    const page = remaining.slice(0, options.limit);
    const hasMore = remaining.length > options.limit;
    const submissionsByContest = groupSubmissionsByContest(data.submissions);
    const contests = page.map((ratingChange) => toContestListItem(analyzeContest({
      ratingChange,
      submissions: submissionsByContest.get(ratingChange.contestId) ?? [],
      metadata: metadata.get(ratingChange.contestId),
    })));
    const last = page[page.length - 1];

    return {
      handle: data.handle,
      contests,
      nextCursor: hasMore && last
        ? encodeCursor({
          ratingUpdateTimeSeconds: ratingUpdateSeconds(last),
          contestId: last.contestId,
        })
        : null,
    };
  }

  async getDetail(
    userId: string,
    contestId: number,
    options: ContestDetailOptions,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<ContestDetailResult> {
    const handle = await this.resolveHandle(userId, options.handle);
    const [data, metadata] = await Promise.all([
      this.loadHandleData(handle, signal),
      this.loadMetadata(signal),
    ]);
    const ratingChange = data.ratingChanges.find((change) => change.contestId === contestId);
    if (!ratingChange) {
      throw new HttpError(404, 'CONTEST_NOT_FOUND', 'Contest was not found in the rated contest history.');
    }
    const contest = analyzeContest({
      ratingChange,
      submissions: data.submissions.filter((submission) => submission.contestId === contestId),
      metadata: metadata.get(contestId),
    });
    return { handle: data.handle, contest };
  }

  private async resolveHandle(userId: string, override?: string): Promise<string> {
    const trimmed = override?.trim();
    if (trimmed) return trimmed;
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundError();
    if (!user.codeforcesHandle) {
      throw new HttpError(
        422,
        'CODEFORCES_HANDLE_REQUIRED',
        'Provide a Codeforces handle or save one on your profile.',
      );
    }
    return user.codeforcesHandle;
  }

  private loadHandleData(handle: string, signal: AbortSignal): Promise<HandleContestData> {
    return this.cache.loadHandle(handle, async () => {
      const [profile, ratingChanges, submissions] = await Promise.all([
        this.codeforces.getUserInfo(handle, signal),
        this.codeforces.getUserRating(handle, signal),
        this.codeforces.getUserStatus(handle, signal),
      ]);
      return { handle: profile.handle, ratingChanges, submissions };
    });
  }

  private async loadMetadata(signal: AbortSignal): Promise<Map<number, NormalizedContestMetadata>> {
    try {
      return await this.cache.loadMetadata(async () => {
        const contests = await this.codeforces.getContestList(signal);
        return new Map(contests.map((contest) => [contest.contestId, contest]));
      });
    } catch (error) {
      if (signal.aborted) throw error;
      logger.warn('contests.metadata_unavailable', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      return new Map();
    }
  }
}

function compareRatingChanges(left: NormalizedRatingChange, right: NormalizedRatingChange): number {
  const timeDifference = ratingUpdateSeconds(right) - ratingUpdateSeconds(left);
  return timeDifference !== 0 ? timeDifference : right.contestId - left.contestId;
}

function isAfterCursor(change: NormalizedRatingChange, cursor: ContestCursor): boolean {
  const seconds = ratingUpdateSeconds(change);
  return seconds < cursor.ratingUpdateTimeSeconds
    || (seconds === cursor.ratingUpdateTimeSeconds && change.contestId < cursor.contestId);
}

function ratingUpdateSeconds(change: NormalizedRatingChange): number {
  return Math.floor(Date.parse(change.date) / 1000);
}

function groupSubmissionsByContest(submissions: NormalizedSubmission[]): Map<number, NormalizedSubmission[]> {
  const grouped = new Map<number, NormalizedSubmission[]>();
  for (const submission of submissions) {
    if (submission.contestId === null) continue;
    const entries = grouped.get(submission.contestId) ?? [];
    entries.push(submission);
    grouped.set(submission.contestId, entries);
  }
  return grouped;
}

function decodeCursor(cursor: string): ContestCursor {
  try {
    const json = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = cursorSchema.safeParse(JSON.parse(json));
    if (!parsed.success || Buffer.from(json).toString('base64url') !== cursor) {
      throw new Error('Invalid cursor.');
    }
    return parsed.data;
  } catch {
    throw new HttpError(422, 'VALIDATION_ERROR', 'The contest cursor is invalid.');
  }
}

function encodeCursor(cursor: ContestCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}
