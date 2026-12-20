import { z } from 'zod';
import { CodeforcesError } from '../../utils/application-error';
import {
  codeforcesContestSchema,
  codeforcesProblemsetSchema,
  codeforcesRatingChangeSchema,
  codeforcesSubmissionSchema,
  codeforcesUserSchema,
} from './schemas';
import { CodeforcesApiRequester } from './codeforces.request';
import type { CodeforcesApiRequestOptions } from './codeforces.request';
import {
  normalizeContestMetadata,
  normalizeIcpcContest,
  normalizeProblemset,
  normalizeProfile,
  normalizeRatingChange,
  normalizeSubmission,
} from './normalizer';
import type {
  NormalizedContestMetadata,
  NormalizedIcpcContest,
  NormalizedProblem,
  NormalizedProfile,
  NormalizedRatingChange,
  NormalizedSubmission,
} from './normalizer';

const HANDLE_PATTERN = /^[A-Za-z0-9_-]{3,24}$/;
const SUBMISSION_PAGE_SIZE = 5_000;
const MAX_SUBMISSIONS = 250_000;

export interface CodeforcesStatusOptions {
  maxPages?: number;
}

export interface CodeforcesClient {
  getUserInfo(handle: string, signal: AbortSignal): Promise<NormalizedProfile>;
  getUserRating(handle: string, signal: AbortSignal): Promise<NormalizedRatingChange[]>;
  getUserStatus(
    handle: string,
    signal: AbortSignal,
    options?: CodeforcesStatusOptions,
  ): Promise<NormalizedSubmission[]>;
}

export class CodeforcesHttpClient implements CodeforcesClient {
  private readonly requester: CodeforcesApiRequester;

  constructor(options: CodeforcesApiRequestOptions = {}) {
    this.requester = new CodeforcesApiRequester(options);
  }

  async getUserInfo(handle: string, signal: AbortSignal): Promise<NormalizedProfile> {
    const normalizedHandle = validateHandle(handle);
    const users = await this.requester.getResult(
      'user.info',
      { handles: normalizedHandle },
      z.array(codeforcesUserSchema),
      signal,
    );
    const user = users[0];
    if (!user || user.handle.toLowerCase() !== normalizedHandle.toLowerCase()) {
      throw new CodeforcesError('CODEFORCES_PROFILE_NOT_FOUND', 404);
    }
    return normalizeProfile(user);
  }

  async getUserRating(handle: string, signal: AbortSignal): Promise<NormalizedRatingChange[]> {
    const normalizedHandle = validateHandle(handle);
    const changes = await this.requester.getResult(
      'user.rating',
      { handle: normalizedHandle },
      z.array(codeforcesRatingChangeSchema),
      signal,
    );
    return changes.map(normalizeRatingChange);
  }

  async getUserStatus(
    handle: string,
    signal: AbortSignal,
    options: CodeforcesStatusOptions = {},
  ): Promise<NormalizedSubmission[]> {
    const normalizedHandle = validateHandle(handle);
    const submissions: NormalizedSubmission[] = [];
    const maxPages = options.maxPages ?? Number.POSITIVE_INFINITY;
    let pages = 0;

    for (let from = 1; from <= MAX_SUBMISSIONS; from += SUBMISSION_PAGE_SIZE) {
      if (pages >= maxPages) return submissions;
      if (signal.aborted) throw abortReason(signal);
      const page = await this.fetchSubmissionPage(normalizedHandle, from, SUBMISSION_PAGE_SIZE, signal);
      pages += 1;
      submissions.push(...page.map(normalizeSubmission));
      if (page.length < SUBMISSION_PAGE_SIZE) return submissions;
      if (pages >= maxPages) return submissions;
    }

    if (pages >= maxPages) return submissions;
    const extra = await this.fetchSubmissionPage(normalizedHandle, MAX_SUBMISSIONS + 1, 1, signal);
    if (extra.length > 0) throw new CodeforcesError('CODEFORCES_HISTORY_LIMIT_EXCEEDED', 422);
    return submissions;
  }

  async getContestList(signal: AbortSignal): Promise<NormalizedContestMetadata[]> {
    const contests = await this.requester.getResult(
      'contest.list',
      {},
      z.array(codeforcesContestSchema),
      signal,
    );
    return contests.map(normalizeContestMetadata);
  }

  async getIcpcContestList(signal: AbortSignal): Promise<NormalizedIcpcContest[]> {
    const contests = await this.requester.getResult(
      'contest.list',
      { gym: 'true' },
      z.array(codeforcesContestSchema),
      signal,
    );
    return contests
      .filter((contest) => contest.type === 'ICPC')
      .map(normalizeIcpcContest);
  }


  async getProblemset(signal: AbortSignal): Promise<NormalizedProblem[]> {
    const problemset = await this.requester.getResult(
      'problemset.problems',
      {},
      codeforcesProblemsetSchema,
      signal,
    );
    return normalizeProblemset(problemset);
  }

  private fetchSubmissionPage(
    handle: string,
    from: number,
    count: number,
    signal: AbortSignal,
  ): Promise<unknown[]> {
    return this.requester.getResult(
      'user.status',
      { handle, from, count },
      z.array(codeforcesSubmissionSchema).max(count),
      signal,
    );
  }
}

function validateHandle(handle: string): string {
  if (!HANDLE_PATTERN.test(handle)) throw new CodeforcesError('CODEFORCES_INVALID_HANDLE', 422);
  return handle;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}
