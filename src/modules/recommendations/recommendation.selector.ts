import type { NormalizedProblem, NormalizedProfile, NormalizedSubmission } from '../codeforces/normalizer';
import type { DeterministicAnalysis } from '../analysis/engine/analysis.types';
import {
  buildReason,
  buildTagStats,
  compareText,
  normalizeTag,
  selectWeakTags,
  type RatingBasis,
} from './recommendation.reason';

export const MAX_RECOMMENDED_PROBLEMS = 6;
const MIN_CANDIDATES = 5;
const MIN_RATING = 800;

export interface RecommendedProblem {
  contestId: number;
  problemIndex: string;
  problemIdentity: string;
  title: string;
  rating: number | null;
  tags: string[];
  reason: string;
  url: string;
}

export interface SelectRecommendedProblemsInput {
  profile: NormalizedProfile;
  deterministic: DeterministicAnalysis;
  submissions: NormalizedSubmission[];
  catalog: NormalizedProblem[];
  solvedProblemIdentities?: Iterable<string>;
}

interface ScoredCandidate {
  problem: NormalizedProblem;
  overlap: number;
}

export function selectRecommendedProblems(
  input: SelectRecommendedProblemsInput,
): RecommendedProblem[] {
  const { profile, deterministic, submissions, catalog } = input;
  const solved = collectSolvedIdentities(submissions, input.solvedProblemIdentities);
  const weakTags = selectWeakTags(deterministic);
  const weakTagSet = new Set(weakTags);
  const target = profile.rating ?? profile.maxRating ?? 1200;
  const basis = ratingBasis(profile);
  const scored = catalog
    .filter((problem) => problem.rating !== null && !solved.has(problem.identity))
    .map((problem) => ({ problem, overlap: overlapCount(problem.tags, weakTagSet) }));

  const pool = new Map<string, ScoredCandidate>();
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
  if (pool.size < MIN_CANDIDATES) addCandidates(wideLow, wideHigh, requireTags);
  if (pool.size < MIN_CANDIDATES && requireTags) addCandidates(undefined, undefined, true);
  if (pool.size < MIN_CANDIDATES) {
    if (requireTags) {
      addCandidates(baseLow, baseHigh);
      if (pool.size < MIN_CANDIDATES) addCandidates(wideLow, wideHigh);
    }
    if (pool.size < MIN_CANDIDATES) addCandidates(undefined, undefined);
  }

  const stats = buildTagStats(deterministic);
  return [...pool.values()]
    .sort((left, right) => compareCandidates(left, right, target))
    .slice(0, MAX_RECOMMENDED_PROBLEMS)
    .map(({ problem }) => ({
      contestId: problem.contestId,
      problemIndex: problem.index,
      problemIdentity: problem.identity,
      title: problem.title,
      rating: problem.rating,
      tags: [...problem.tags],
      reason: buildReason(problem, weakTags, stats, basis, target),
      url: `https://codeforces.com/problemset/problem/${problem.contestId}/${problem.index}`,
    }));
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

function ratingBasis(profile: NormalizedProfile): RatingBasis {
  if (profile.rating !== null) return 'your current rating';
  if (profile.maxRating !== null) return 'your max rating';
  return 'a starting rating';
}

function max(a: number, b: number): number {
  return a > b ? a : b;
}
