import type { NormalizedProblem, NormalizedSubmission } from '../codeforces/normalizer';
import type { DeterministicAnalysis } from '../analysis/engine/analysis.types';
import {
  buildReason,
  buildTagStats,
  compareText,
  normalizeTag,
  selectWeakTags,
  type RatingBasis,
} from '../recommendations/recommendation.reason';
import type { TrainingItemOrigin } from './training.types';

export const TRAINING_PLAN_MAX_ITEMS = 7;
export const TRAINING_PLAN_TARGET_ITEMS = 5;
const MIN_RATING = 800;
const DEFAULT_TARGET_RATING = 1200;
const MIN_FALLBACK_BUCKET_ATTEMPTS = 3;

export interface SelectedTrainingProblem {
  contestId: number;
  problemIndex: string;
  problemIdentity: string;
  title: string;
  rating: number | null;
  tags: string[];
  reason: string;
  origin: TrainingItemOrigin;
}

export interface MissedOpportunityPriorityInput {
  problemIdentity: string;
  priority: 'high' | 'medium';
}

export function deriveMissedOpportunityPriorities(
  report: Pick<DeterministicAnalysis, 'ratingProgression'>,
  submissions: NormalizedSubmission[],
): MissedOpportunityPriorityInput[] {
  const ratingBeforeByContest = new Map(
    report.ratingProgression.map((contest) => [contest.contestId, contest.ratingBefore]),
  );
  const solved = collectSolvedIdentities(submissions, undefined);
  const priorities = new Map<string, 'high' | 'medium'>();
  for (const submission of submissions) {
    const identity = submission.problemIdentity;
    if (!identity || solved.has(identity)) continue;
    if (submission.verdict === 'accepted') continue;
    if (submission.contestId === null) continue;
    if (submission.participantType !== 'CONTESTANT' && submission.participantType !== null) continue;
    const ratingBefore = ratingBeforeByContest.get(submission.contestId);
    if (ratingBefore === undefined) continue;
    const priority = submission.rating !== null && submission.rating <= ratingBefore
      ? 'high'
      : 'medium';
    if (priority === 'high' || !priorities.has(identity)) priorities.set(identity, priority);
  }
  return [...priorities.entries()].map(([problemIdentity, priority]) => ({
    problemIdentity,
    priority,
  }));
}

export interface SelectTrainingProblemsInput {
  report: import('../analysis/engine/analysis.types').DeterministicAnalysis;
  submissions: import('../codeforces/normalizer').NormalizedSubmission[];
  catalog: import('../codeforces/normalizer').NormalizedProblem[];
  solvedProblemIdentities?: Iterable<string>;
  missedOpportunities?: Iterable<MissedOpportunityPriorityInput>;
}

interface ScoredCandidate {
  problem: NormalizedProblem;
  overlap: number;
}

export function selectTrainingProblems(
  input: SelectTrainingProblemsInput,
): SelectedTrainingProblem[] {
  const { report, submissions, catalog } = input;
  const solved = collectSolvedIdentities(submissions, input.solvedProblemIdentities);
  const weakTags = selectWeakTags(report);
  const weakTagSet = new Set(weakTags);
  const target = selectTargetRating(report, submissions);
  const basis = ratingBasis(report);
  const unsolvedCatalog = catalog
    .filter((problem) => !solved.has(problem.identity))
    .map((problem) => ({ problem, overlap: overlapCount(problem.tags, weakTagSet) }));
  const scoredByIdentity = new Map(unsolvedCatalog.map((candidate) => [candidate.problem.identity, candidate]));
  // Weak-tag fillers stay inside the rating band, but missed/attempted problems may be unrated.
  const scored = unsolvedCatalog.filter((candidate) => candidate.problem.rating !== null);

  const baseLow = max(MIN_RATING, target - 200);
  const baseHigh = target + 300;
  const wideLow = max(MIN_RATING, target - 400);
  const wideHigh = target + 500;

  const explicitPriorities = new Map<string, 'high' | 'medium'>();
  for (const missed of input.missedOpportunities ?? []) {
    explicitPriorities.set(missed.problemIdentity, missed.priority);
  }
  const ratingBeforeByContest = new Map(
    report.ratingProgression.map((contest) => [contest.contestId, contest.ratingBefore]),
  );
  const attempted = collectAttemptedUnsolved(submissions, solved);
  const priorityCandidates = [...attempted.entries()]
    .map(([identity, meta]) => {
      const candidate = scoredByIdentity.get(identity);
      if (!candidate) return null;
      const explicit = explicitPriorities.get(identity);
      const rating = meta.rating ?? candidate.problem.rating;
      const ratingBefore = meta.contestId === null
        ? undefined
        : ratingBeforeByContest.get(meta.contestId);
      const priority: 'high' | 'medium' = explicit ?? (
        meta.contestant
        && rating !== null
        && ratingBefore !== undefined
        && rating <= ratingBefore
          ? 'high'
          : 'medium'
      );
      const missedContest = meta.contestant || explicit !== undefined;
      return {
        candidate,
        origin: (missedContest ? 'missed_contest' : 'attempted_unsolved') as TrainingItemOrigin,
        contestant: meta.contestant,
        priority,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .sort((left, right) =>
      priorityRank(left.priority) - priorityRank(right.priority)
      || Number(right.contestant) - Number(left.contestant)
      || compareCandidates(left.candidate, right.candidate, target));
  const priority = priorityCandidates.slice(0, TRAINING_PLAN_MAX_ITEMS);
  const priorityIdentities = new Set(
    priority.map(({ candidate }) => candidate.problem.identity),
  );

  const stats = buildTagStats(report);
  const mapProblem = (
    problem: NormalizedProblem,
    origin: TrainingItemOrigin,
    priority: 'high' | 'medium' = 'medium',
  ): SelectedTrainingProblem => {
    const rating = problem.rating ?? target;
    const baseReason = problem.rating !== null && rating >= baseLow && rating <= baseHigh
      ? buildReason(problem, weakTags, stats, basis, target)
      : `Unsolved problem rated ${problem.rating ?? 'unrated'} added to fill your weekly plan (target ${target}).`;
    const reason = origin === 'missed_contest'
      ? `${priority === 'high' ? 'Missed contest problem (high priority)' : 'Missed contest problem'}: ${baseReason}`
      : origin === 'attempted_unsolved'
        ? `Attempted but unsolved: ${baseReason}`
        : `Weak-tag practice: ${baseReason}`;
    return {
      contestId: problem.contestId,
      problemIndex: problem.index,
      problemIdentity: problem.identity,
      title: problem.title,
      rating: problem.rating,
      tags: [...problem.tags],
      reason: reason.slice(0, 300),
      origin,
    };
  };

  const selectedPriority = priority.map(({ candidate, origin, priority: itemPriority }) =>
    mapProblem(candidate.problem, origin, itemPriority));
  const fillers = priorityIdentities.size === 0
    ? scored
    : scored.filter((candidate) => !priorityIdentities.has(candidate.problem.identity));
  const availableSlots = TRAINING_PLAN_MAX_ITEMS - selectedPriority.length;
  if (availableSlots <= 0) return selectedPriority;

  const pool = new Map<string, ScoredCandidate>();
  // Deterministic map insertion order irrelevant: final sort is total.
  const addCandidates = (low?: number, high?: number, taggedOnly = false): void => {
    for (const candidate of fillers) {
      const rating = candidate.problem.rating;
      if (rating === null) continue;
      if (taggedOnly && candidate.overlap === 0) continue;
      if (low !== undefined && rating < low) continue;
      if (high !== undefined && rating > high) continue;
      if (!pool.has(candidate.problem.identity)) pool.set(candidate.problem.identity, candidate);
    }
  };
  const enough = () => selectedPriority.length + pool.size >= TRAINING_PLAN_TARGET_ITEMS;
  const requireTags = weakTagSet.size > 0;

  addCandidates(baseLow, baseHigh, requireTags);
  if (!enough()) addCandidates(wideLow, wideHigh, requireTags);
  if (!enough() && requireTags) addCandidates(undefined, undefined, true);
  if (!enough()) {
    if (requireTags) {
      addCandidates(baseLow, baseHigh);
      if (!enough()) addCandidates(wideLow, wideHigh);
    }
    if (!enough()) addCandidates(undefined, undefined);
  }

  const selectedFillers = [...pool.values()]
    .sort((left, right) => compareCandidates(left, right, target))
    .slice(0, availableSlots)
    .map(({ problem }) => mapProblem(problem, 'weak_tag'));
  return [...selectedPriority, ...selectedFillers];
}

function collectSolvedIdentities(
  submissions: NormalizedSubmission[],
  solvedProblemIdentities: Iterable<string> | undefined,
): Set<string> {
  const solved = new Set<string>(solvedProblemIdentities ?? []);
  for (const submission of submissions) {
    if (submission.verdict === 'accepted' && submission.problemIdentity) {
      solved.add(submission.problemIdentity);
    }
  }
  return solved;
}

interface AttemptedUnsolvedMeta {
  contestant: boolean;
  rating: number | null;
  contestId: number | null;
}

function collectAttemptedUnsolved(
  submissions: NormalizedSubmission[],
  solved: Set<string>,
): Map<string, AttemptedUnsolvedMeta> {
  const attempted = new Map<string, AttemptedUnsolvedMeta>();
  for (const submission of submissions) {
    const identity = submission.problemIdentity;
    if (!identity || solved.has(identity)) continue;
    if (submission.verdict === 'accepted') continue;
    const existing = attempted.get(identity);
    const contestant = submission.participantType === 'CONTESTANT';
    if (existing) {
      existing.contestant = existing.contestant || contestant;
      existing.rating ??= submission.rating;
      existing.contestId ??= submission.contestId;
    } else {
      attempted.set(identity, {
        contestant,
        rating: submission.rating,
        contestId: submission.contestId,
      });
    }
  }
  return attempted;
}

function priorityRank(priority: 'high' | 'medium'): number {
  return priority === 'high' ? 0 : 1;
}

function overlapCount(tags: string[], weakTagSet: Set<string>): number {
  if (weakTagSet.size === 0) return 0;
  let count = 0;
  for (const tag of tags) {
    if (weakTagSet.has(normalizeTag(tag))) count += 1;
  }
  return count;
}

function compareCandidates(a: ScoredCandidate, b: ScoredCandidate, target: number): number {
  const overlapDiff = b.overlap - a.overlap;
  if (overlapDiff !== 0) return overlapDiff;
  const distanceDiff = Math.abs((a.problem.rating ?? 0) - target)
    - Math.abs((b.problem.rating ?? 0) - target);
  if (distanceDiff !== 0) return distanceDiff;
  const solvedA = a.problem.solvedCount ?? -1;
  const solvedB = b.problem.solvedCount ?? -1;
  if (solvedA !== solvedB) return solvedB - solvedA;
  if (a.problem.contestId !== b.problem.contestId) return a.problem.contestId - b.problem.contestId;
  return compareText(a.problem.index, b.problem.index);
}

function selectTargetRating(
  report: DeterministicAnalysis,
  submissions: NormalizedSubmission[],
): number {
  const { profile } = report;
  if (profile.rating !== null) return profile.rating;
  if (profile.maxRating !== null) return profile.maxRating;
  return difficultyFallbackTarget(report, submissions) ?? DEFAULT_TARGET_RATING;
}

function difficultyFallbackTarget(
  report: DeterministicAnalysis,
  submissions: NormalizedSubmission[],
): number | null {
  const buckets = report.difficultyStatistics
    .filter((bucket) => !bucket.isUnrated
      && bucket.attemptedProblems >= MIN_FALLBACK_BUCKET_ATTEMPTS
      && bucket.solveRate !== null
      && bucket.minRating !== null)
    .map((bucket) => ({
      solveRate: bucket.solveRate ?? 1,
      midpoint: bucketMidpoint(bucket.minRating ?? 0, bucket.maxRatingExclusive),
      weight: bucket.attemptedProblems,
    }))
    .sort((left, right) =>
      left.solveRate - right.solveRate
      || right.weight - left.weight
      || left.midpoint - right.midpoint);
  const candidate = buckets[0]?.midpoint;
  if (candidate === undefined) return null;
  const solvedCap = maxAcceptedRating(submissions) ?? DEFAULT_TARGET_RATING;
  return Math.min(candidate, solvedCap);
}

function maxAcceptedRating(submissions: NormalizedSubmission[]): number | null {
  let maxRating: number | null = null;
  for (const submission of submissions) {
    if (submission.verdict !== 'accepted' || submission.rating === null) continue;
    if (maxRating === null || submission.rating > maxRating) maxRating = submission.rating;
  }
  return maxRating;
}

function bucketMidpoint(minRating: number, maxRatingExclusive: number | null): number {
  if (maxRatingExclusive === null) return minRating;
  return Math.round((minRating + maxRatingExclusive) / 2);
}

function ratingBasis(report: DeterministicAnalysis): RatingBasis {
  if (report.profile.rating !== null) return 'your current rating';
  if (report.profile.maxRating !== null) return 'your max rating';
  return 'a starting rating';
}

function max(a: number, b: number): number {
  return a > b ? a : b;
}
