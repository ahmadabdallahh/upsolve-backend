import { CodeforcesError, HttpError, NotFoundError } from '../../utils/application-error';
import { logger } from '../../utils/logger';
import { uniqueSubmissions } from '../analysis/engine/problem-index';
import type { CodeforcesClient } from '../codeforces/codeforces.client';
import type {
  NormalizedContestMetadata,
  NormalizedIcpcContest,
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
import { decodeCursor, encodeCursor } from './contests.validation';
import type { ContestCursor } from './contests.validation';

export const CONTEST_LOAD_TIMEOUT_MS = 180_000;
export const CONTEST_MAX_SUBMISSION_PAGES = 10;
export const ICPC_CONTESTS_MAX = 50;

export type ContestCodeforcesClient = Pick<
  CodeforcesClient,
  'getUserInfo' | 'getUserRating' | 'getUserStatus'
> & {
  getContestList(signal: AbortSignal): Promise<NormalizedContestMetadata[]>;
  getIcpcContestList?(signal: AbortSignal): Promise<NormalizedIcpcContest[]>;
};

export interface ContestListOptions {
  handle?: string;
  limit: number;
  cursor?: string;
}

export interface ContestDetailOptions {
  handle?: string;
}

interface DerivedHandleData {
  sortedRatingChanges: NormalizedRatingChange[];
  ratingChangesById: Map<number, NormalizedRatingChange>;
  submissionsByContest: Map<number, NormalizedSubmission[]>;
}

export class ContestService {
  private readonly derived = new WeakMap<HandleContestData, DerivedHandleData>();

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
    const cursorFilters = { handle: options.handle?.trim().toLowerCase() ?? null };
    const cursor = options.cursor ? decodeCursor(options.cursor, cursorFilters) : undefined;
    const handle = await this.resolveHandle(userId, options.handle);
    const [data, metadata] = await Promise.all([
      this.waitFor(this.loadHandleData(handle, userId), signal),
      this.waitFor(this.loadMetadata(), signal),
    ]);
    const derived = this.deriveHandleData(data);
    const remaining = cursor
      ? derived.sortedRatingChanges.filter((change) => isAfterCursor(change, cursor))
      : derived.sortedRatingChanges;
    const page = remaining.slice(0, options.limit);
    const hasMore = remaining.length > options.limit;
    const contests = page.map((ratingChange) => toContestListItem(analyzeContest({
      ratingChange,
      submissions: derived.submissionsByContest.get(ratingChange.contestId) ?? [],
      metadata: metadata.get(ratingChange.contestId),
    })));
    const last = page[page.length - 1];

    return {
      handle: data.handle,
      contests,
      nextCursor: hasMore && last
        ? encodeCursor({
          ratingUpdateTimeSeconds: last.ratingUpdateTimeSeconds,
          contestId: last.contestId,
        }, cursorFilters)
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
      this.waitFor(this.loadHandleData(handle, userId), signal),
      this.waitFor(this.loadMetadata(), signal),
    ]);
    const derived = this.deriveHandleData(data);
    const ratingChange = derived.ratingChangesById.get(contestId);
    if (!ratingChange) {
      throw new HttpError(404, 'CONTEST_NOT_FOUND', 'Contest was not found in the rated contest history.');
    }
    const contest = analyzeContest({
      ratingChange,
      submissions: derived.submissionsByContest.get(contestId) ?? [],
      metadata: metadata.get(contestId),
    });
    return { handle: data.handle, contest };
  }

  async listIcpcContests(
    signal: AbortSignal = new AbortController().signal,
  ): Promise<NormalizedIcpcContest[]> {
    return this.waitFor(this.loadIcpcContests(), signal);
  }

  private loadIcpcContests(): Promise<NormalizedIcpcContest[]> {
    return this.cache.loadIcpcContests(async (cacheSignal) => {
      const contests = await this.codeforces.getIcpcContestList?.(cacheSignal);
      if (!contests) throw new CodeforcesError();
      return [...contests].sort(compareIcpcContests).slice(0, ICPC_CONTESTS_MAX);
    });
  }

  private deriveHandleData(data: HandleContestData): DerivedHandleData {
    const cached = this.derived.get(data);
    if (cached) return cached;
    const sortedRatingChanges = [...data.ratingChanges].sort(compareRatingChanges);
    const derived: DerivedHandleData = {
      sortedRatingChanges,
      ratingChangesById: new Map(sortedRatingChanges.map((change) => [change.contestId, change])),
      submissionsByContest: groupSubmissionsByContest(data.submissions),
    };
    this.derived.set(data, derived);
    return derived;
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

  private loadHandleData(handle: string, identity: string): Promise<HandleContestData> {
    return this.cache.loadHandle(handle, async (cacheSignal) => {
      const timeoutSignal = AbortSignal.timeout(CONTEST_LOAD_TIMEOUT_MS);
      const controller = new AbortController();
      const fetchSignal = AbortSignal.any([timeoutSignal, controller.signal, cacheSignal]);
      try {
        const [profile, ratingChanges, rawSubmissions] = await Promise.all([
          this.codeforces.getUserInfo(handle, fetchSignal),
          this.codeforces.getUserRating(handle, fetchSignal),
          this.codeforces.getUserStatus(handle, fetchSignal, {
            maxPages: CONTEST_MAX_SUBMISSION_PAGES,
          }),
        ]);
        const submissions = uniqueSubmissions(rawSubmissions);
        return { handle: profile.handle, ratingChanges, submissions };
      } catch (error) {
        controller.abort(error);
        if (timeoutSignal.aborted) {
          throw new HttpError(504, 'CODEFORCES_TIMEOUT', 'Codeforces history load timed out.');
        }
        if (error instanceof HttpError && error.code === 'CONFLICTING_SUBMISSION_ID') {
          throw new HttpError(502, 'CONFLICTING_SUBMISSION_ID', 'Codeforces returned conflicting submission ids.');
        }
        throw error;
      }
    }, identity);
  }

  private async loadMetadata(): Promise<Map<number, NormalizedContestMetadata>> {
    try {
      return await this.cache.loadMetadata(async () => {
        const timeoutSignal = AbortSignal.timeout(CONTEST_LOAD_TIMEOUT_MS);
        try {
          const contests = await this.codeforces.getContestList(timeoutSignal);
          return new Map(contests.map((contest) => [contest.contestId, contest]));
        } catch (error) {
          if (timeoutSignal.aborted) {
            throw new CodeforcesError('CODEFORCES_TIMEOUT', 504);
          }
          throw error;
        }
      });
    } catch (error) {
      if (error instanceof CodeforcesError
        || (error instanceof HttpError && error.code === 'CODEFORCES_TIMEOUT')) {
        if (error instanceof CodeforcesError && error.code === 'CODEFORCES_INVALID_RESPONSE') {
          throw error;
        }
        const stale = this.cache.getStaleMetadata();
        if (stale) return stale;
        logger.warn('contests.metadata_unavailable', {
          errorName: error.name,
        });
        return new Map();
      }
      throw error;
    }
  }

  private waitFor<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }
}

function compareRatingChanges(left: NormalizedRatingChange, right: NormalizedRatingChange): number {
  const timeDifference = right.ratingUpdateTimeSeconds - left.ratingUpdateTimeSeconds;
  return timeDifference !== 0 ? timeDifference : right.contestId - left.contestId;
}

function compareIcpcContests(left: NormalizedIcpcContest, right: NormalizedIcpcContest): number {
  if (left.startTimeSeconds !== right.startTimeSeconds) {
    if (left.startTimeSeconds === null) return 1;
    if (right.startTimeSeconds === null) return -1;
    return right.startTimeSeconds - left.startTimeSeconds;
  }
  return right.contestId - left.contestId;
}

function isAfterCursor(change: NormalizedRatingChange, cursor: ContestCursor): boolean {
  const seconds = change.ratingUpdateTimeSeconds;
  return seconds < cursor.ratingUpdateTimeSeconds
    || (seconds === cursor.ratingUpdateTimeSeconds && change.contestId < cursor.contestId);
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
