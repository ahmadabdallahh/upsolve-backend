import { mean, median, ratio } from '../analysis/engine/numeric';
import { uniqueSubmissions } from '../analysis/engine/problem-index';
import type { NormalizedSubmission } from '../codeforces/normalizer';
import type {
  ContestAnalysisDetail,
  ContestAnalysisInput,
  ContestListItem,
  ContestMissedOpportunity,
  ContestProblemAnalysis,
  ContestVerdictCounts,
  ContestWindowSource,
  MissedOpportunityPriority,
} from './contest.analysis.types';

const PRIORITY_ORDER: Record<MissedOpportunityPriority, number> = {
  high: 0,
  medium: 1,
};

interface ContestWindow {
  source: ContestWindowSource;
  startAt: string | null;
  durationSeconds: number | null;
  isInContest: (submission: NormalizedSubmission) => boolean;
  isAfterWindow: (submission: NormalizedSubmission) => boolean;
}

export function analyzeContest(input: ContestAnalysisInput): ContestAnalysisDetail {
  const { ratingChange, metadata } = input;
  const window = resolveWindow(input);
  const submissions = uniqueContestSubmissions(input.submissions, ratingChange.contestId);
  const inContestSubmissions = submissions.filter(window.isInContest);
  const byProblem = groupByProblem(submissions, ratingChange.contestId);
  const problems = [...byProblem.entries()]
    .map(([problemIdentity, problemSubmissions]) => analyzeProblem({
      problemIdentity,
      submissions: problemSubmissions,
      window,
      ratingChange,
    }))
    .filter((problem): problem is ContestProblemAnalysis => problem !== null)
    .sort((left, right) => left.problemIndex.localeCompare(right.problemIndex));

  const solvedProblems = problems.filter((problem) => problem.status === 'solved_in_contest');
  const missed = problems.filter((problem) => problem.missedOpportunity);
  const upsolved = missed.filter((problem) => problem.status === 'upsolved');
  const stillUnsolved = missed.filter((problem) => problem.status === 'unsolved');
  const highPriority = missed.filter((problem) => problem.priority === 'high');
  const mediumPriority = missed.filter((problem) => problem.priority === 'medium');
  const acceptedInContest = inContestSubmissions.filter((submission) => submission.verdict === 'accepted');
  const failedInContest = inContestSubmissions.filter((submission) => submission.verdict === 'failed');
  const solveDurations = solvedProblems
    .map((problem) => problem.solveDurationSeconds)
    .filter((duration): duration is number => duration !== null);

  return {
    contestId: ratingChange.contestId,
    contestName: ratingChange.contestName,
    date: ratingChange.date,
    ratingBefore: ratingChange.ratingBefore,
    ratingAfter: ratingChange.ratingAfter,
    ratingChange: ratingChange.change,
    rank: ratingChange.rank,
    startAt: window.startAt,
    durationSeconds: window.durationSeconds,
    windowSource: window.source,
    summary: {
      attemptedProblems: problems.length,
      solvedProblems: solvedProblems.length,
      missedOpportunityCount: missed.length,
      highPriorityMissedCount: highPriority.length,
      mediumPriorityMissedCount: mediumPriority.length,
      upsolvedProblems: upsolved.length,
      stillUnsolvedProblems: stillUnsolved.length,
      submissionCount: inContestSubmissions.length,
      failedSubmissionCount: failedInContest.length,
      acceptanceRate: ratio(acceptedInContest.length, inContestSubmissions.length),
      solveRate: ratio(solvedProblems.length, problems.length),
      averageSolveDurationSeconds: mean(solveDurations),
      medianSolveDurationSeconds: median(solveDurations),
    },
    problems,
    missedOpportunities: missed
      .map(toMissedOpportunity)
      .sort((left, right) => PRIORITY_ORDER[left.priority] - PRIORITY_ORDER[right.priority]
        || left.problemIndex.localeCompare(right.problemIndex)),
  };
}

export function toContestListItem(detail: ContestAnalysisDetail): ContestListItem {
  return {
    contestId: detail.contestId,
    contestName: detail.contestName,
    date: detail.date,
    ratingBefore: detail.ratingBefore,
    ratingAfter: detail.ratingAfter,
    ratingChange: detail.ratingChange,
    rank: detail.rank,
    windowSource: detail.windowSource,
    attemptedProblems: detail.summary.attemptedProblems,
    solvedProblems: detail.summary.solvedProblems,
    upsolvedProblems: detail.summary.upsolvedProblems,
    stillUnsolvedProblems: detail.summary.stillUnsolvedProblems,
    missedOpportunityCount: detail.summary.missedOpportunityCount,
    highPriorityMissedCount: detail.summary.highPriorityMissedCount,
    mediumPriorityMissedCount: detail.summary.mediumPriorityMissedCount,
    submissionCount: detail.summary.submissionCount,
    failedSubmissionCount: detail.summary.failedSubmissionCount,
  };
}

function analyzeProblem(input: {
  problemIdentity: string;
  submissions: NormalizedSubmission[];
  window: ContestWindow;
  ratingChange: ContestAnalysisInput['ratingChange'];
}): ContestProblemAnalysis | null {
  const { problemIdentity, submissions, window, ratingChange } = input;
  const inContest = submissions.filter(window.isInContest);
  const firstInContest = inContest[0];
  if (!firstInContest || firstInContest.problemIndex === null) return null;

  const firstInContestAccepted = inContest.find((submission) => submission.verdict === 'accepted');
  const acceptedSubmissions = submissions.filter((submission) => submission.verdict === 'accepted');
  const firstAccepted = acceptedSubmissions[0];
  const hasUpsolveAcceptance = acceptedSubmissions.some((submission) =>
    !isOfficialParticipation(submission) || window.isAfterWindow(submission));
  const lastSubmission = submissions[submissions.length - 1] ?? firstInContest;
  const status = firstInContestAccepted
    ? 'solved_in_contest'
    : hasUpsolveAcceptance
      ? 'upsolved'
      : 'unsolved';
  const missedOpportunity = status !== 'solved_in_contest';
  const rating = firstNonNullRating(submissions);
  const priority: MissedOpportunityPriority | null = missedOpportunity
    ? rating !== null && rating <= ratingChange.ratingBefore ? 'high' : 'medium'
    : null;

  return {
    problemIdentity,
    problemIndex: firstInContest.problemIndex,
    rating,
    tags: uniqueTags(submissions),
    status,
    attemptedInContest: true,
    solvedInContest: status === 'solved_in_contest',
    missedOpportunity,
    priority,
    wrongAttempts: inContest.filter((submission) => submission.verdict === 'failed').length,
    verdictCounts: countVerdicts(submissions),
    firstAttemptAt: toIso(firstInContest.creationTimeSeconds),
    lastAttemptAt: toIso(lastSubmission.creationTimeSeconds),
    firstAcceptedAt: firstAccepted ? toIso(firstAccepted.creationTimeSeconds) : null,
    solveDurationSeconds: firstInContestAccepted
      ? firstInContestAccepted.creationTimeSeconds - firstInContest.creationTimeSeconds
      : null,
  };
}

function resolveWindow(input: ContestAnalysisInput): ContestWindow {
  const ratingUpdateSeconds = input.ratingChange.ratingUpdateTimeSeconds;
  const metadata = input.metadata;
  if (metadata && metadata.startTimeSeconds !== null) {
    const startSeconds = metadata.startTimeSeconds;
    const endSeconds = startSeconds + metadata.durationSeconds;
    return {
      source: 'contest_metadata',
      startAt: toIso(startSeconds),
      durationSeconds: metadata.durationSeconds,
      isInContest: (submission) => isOfficialParticipation(submission)
        && submission.creationTimeSeconds >= startSeconds
        && submission.creationTimeSeconds <= endSeconds,
      isAfterWindow: (submission) => submission.creationTimeSeconds > endSeconds,
    };
  }
  return {
    source: 'rating_update_cutoff',
    startAt: null,
    durationSeconds: null,
    isInContest: (submission) => isOfficialParticipation(submission)
      && submission.creationTimeSeconds <= ratingUpdateSeconds,
    isAfterWindow: (submission) => submission.creationTimeSeconds > ratingUpdateSeconds,
  };
}

function uniqueContestSubmissions(
  submissions: NormalizedSubmission[],
  contestId: number,
): NormalizedSubmission[] {
  const filtered = submissions.filter((submission) => submission.contestId === contestId
    && submission.problemIndex !== null
    && submission.problemIdentity !== null);
  return uniqueSubmissions(filtered);
}

function isOfficialParticipation(submission: NormalizedSubmission): boolean {
  return submission.participantType === 'CONTESTANT' || submission.participantType === null;
}

function groupByProblem(
  submissions: NormalizedSubmission[],
  contestId: number,
): Map<string, NormalizedSubmission[]> {
  const grouped = new Map<string, NormalizedSubmission[]>();
  for (const submission of submissions) {
    const identity = submission.problemIdentity ?? `${contestId}:${submission.problemIndex}`;
    const entries = grouped.get(identity) ?? [];
    entries.push(submission);
    grouped.set(identity, entries);
  }
  return grouped;
}

function firstNonNullRating(submissions: NormalizedSubmission[]): number | null {
  return submissions.find((submission) => submission.rating !== null)?.rating ?? null;
}

function uniqueTags(submissions: NormalizedSubmission[]): string[] {
  return [...new Set(submissions.flatMap((submission) => submission.tags))].sort();
}

function countVerdicts(submissions: NormalizedSubmission[]): ContestVerdictCounts {
  const counts: ContestVerdictCounts = { accepted: 0, failed: 0, unjudged: 0 };
  for (const submission of submissions) {
    counts[submission.verdict] += 1;
  }
  return counts;
}

function toMissedOpportunity(problem: ContestProblemAnalysis): ContestMissedOpportunity {
  return {
    problemIdentity: problem.problemIdentity,
    problemIndex: problem.problemIndex,
    rating: problem.rating,
    tags: problem.tags,
    priority: problem.priority ?? 'medium',
    wrongAttempts: problem.wrongAttempts,
    firstAttemptAt: problem.firstAttemptAt,
    lastAttemptAt: problem.lastAttemptAt,
    upsolved: problem.status === 'upsolved',
    firstAcceptedAt: problem.firstAcceptedAt,
  };
}

function toIso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}
