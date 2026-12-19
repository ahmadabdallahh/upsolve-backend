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

export const TRAINING_PLAN_MAX_ITEMS = 7;
export const TRAINING_PLAN_TARGET_ITEMS = 5;
const MIN_RATING = 800;
const DEFAULT_TARGET_RATING = 1200;

export interface SelectedTrainingProblem {
  contestId: number;
  problemIndex: string;
  problemIdentity: string;
  title: string;
  rating: number | null;
  tags: string[];
  reason: string;
}

export interface SelectTrainingProblemsInput {
  report: import('../analysis/engine/analysis.types').DeterministicAnalysis;
  submissions: import('../codeforces/normalizer').NormalizedSubmission[];
  catalog: import('../codeforces/normalizer').NormalizedProblem[];
  solvedProblemIdentities?: Iterable<string>;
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
  const target = selectTargetRating(report);
  const basis = ratingBasis(report);
  const scored = catalog
    .filter((problem) => problem.rating !== null && !solved.has(problem.identity))
    .map((problem) => ({ problem, overlap: overlapCount(problem.tags, weakTagSet) }));

  const pool = new Map<string, ScoredCandidate>();
  // Deterministic map insertion order irrelevant: final sort is total.
  const addCandidates = (low?: number, high?: number, taggedOnly = false): void => {
    for (const candidate of scored) {
      const rating = candidate.problem.rating;
      if (rating === null) continue;
      if (taggedOnly && candidate.overlap === 0) continue;
      if (low !== undefined && rating < low) continue;
      if (high !== undefined && rating > high) continue;
      if (!pool.has(candidate.problem.identity)) pool.set(candidate.problem.identity, candidate);
    }
  };

  const baseLow = max(MIN_RATING, target - 200);
  const baseHigh = target + 300;
  const wideLow = max(MIN_RATING, target - 400);
  const wideHigh = target + 500;
  const requireTags = weakTagSet.size > 0;

  addCandidates(baseLow, baseHigh, requireTags);
  if (pool.size < TRAINING_PLAN_TARGET_ITEMS) addCandidates(wideLow, wideHigh, requireTags);
  if (pool.size < TRAINING_PLAN_TARGET_ITEMS && requireTags) addCandidates(undefined, undefined, true);
  if (pool.size < TRAINING_PLAN_TARGET_ITEMS) {
    if (requireTags) {
      addCandidates(baseLow, baseHigh);
      if (pool.size < TRAINING_PLAN_TARGET_ITEMS) addCandidates(wideLow, wideHigh);
    }
    if (pool.size < TRAINING_PLAN_TARGET_ITEMS) addCandidates(undefined, undefined);
  }

  const stats = buildTagStats(report);
  return [...pool.values()]
    .sort((left, right) => compareCandidates(left, right, target))
    .slice(0, TRAINING_PLAN_MAX_ITEMS)
    .map(({ problem }) => {
      const rating = problem.rating ?? target;
      const reason = rating >= baseLow && rating <= baseHigh
        ? buildReason(problem, weakTags, stats, basis, target)
        : `Unsolved problem rated ${rating} added to fill your weekly plan (target ${target}).`;
      return {
        contestId: problem.contestId,
        problemIndex: problem.index,
        problemIdentity: problem.identity,
        title: problem.title,
        rating: problem.rating,
        tags: [...problem.tags],
        reason: reason.slice(0, 300),
      };
    });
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

function selectTargetRating(report: DeterministicAnalysis): number {
  const { profile } = report;
  if (profile.rating !== null) return profile.rating;
  if (profile.maxRating !== null) return profile.maxRating;
  return difficultyFallbackTarget(report) ?? DEFAULT_TARGET_RATING;
}

function difficultyFallbackTarget(report: DeterministicAnalysis): number | null {
  const buckets = report.difficultyStatistics
    .filter((bucket) => !bucket.isUnrated
      && bucket.attemptedProblems > 0
      && bucket.solveRate !== null
      && bucket.minRating !== null)
    .map((bucket) => ({
      solveRate: bucket.solveRate ?? 1,
      midpoint: bucketMidpoint(bucket.minRating ?? 0, bucket.maxRatingExclusive),
    }))
    .sort((left, right) => left.solveRate - right.solveRate || left.midpoint - right.midpoint);
  return buckets[0]?.midpoint ?? null;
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
