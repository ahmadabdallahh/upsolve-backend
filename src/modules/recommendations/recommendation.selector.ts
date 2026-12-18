import type { NormalizedProblem, NormalizedProfile, NormalizedSubmission } from '../codeforces/normalizer';
import type { DeterministicAnalysis } from '../analysis/engine/analysis.types';

export const MAX_RECOMMENDED_PROBLEMS = 6;
const MAX_REASON_LENGTH = 300;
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
}

export function selectRecommendedProblems(
  input: SelectRecommendedProblemsInput,
): RecommendedProblem[] {
  const { profile, deterministic, submissions, catalog } = input;
  const solved = new Set(
    submissions
      .filter((submission) => submission.verdict === 'accepted' && submission.problemIdentity)
      .map((submission) => submission.problemIdentity!),
  );
  const weakTags = selectWeakTags(deterministic);
  const target = profile.rating ?? profile.maxRating ?? 1200;
  const unsolved = catalog.filter((problem) => !solved.has(problem.identity));

  let candidates = filterCandidates(unsolved, weakTags, max(MIN_RATING, target - 200), target + 300);
  if (candidates.length < 5) {
    candidates = filterCandidates(
      unsolved,
      weakTags,
      max(MIN_RATING, target - 400),
      target + 500,
    );
  }
  if (candidates.length < 5 && weakTags.length > 0) {
    candidates = filterCandidates(unsolved, weakTags, undefined, undefined);
  }

  const stats = buildTagStats(deterministic);
  const sorted = [...candidates].sort((a, b) => compareCandidates(a, b, weakTags, target));
  const seen = new Set<string>();
  const selected: RecommendedProblem[] = [];
  for (const problem of sorted) {
    if (seen.has(problem.identity)) continue;
    seen.add(problem.identity);
    selected.push({
      contestId: problem.contestId,
      problemIndex: problem.index,
      problemIdentity: problem.identity,
      title: problem.title,
      rating: problem.rating,
      tags: [...problem.tags],
      reason: buildReason(problem, weakTags, stats, target),
      url: `https://codeforces.com/problemset/problem/${problem.contestId}/${problem.index}`,
    });
    if (selected.length >= MAX_RECOMMENDED_PROBLEMS) break;
  }
  return selected;
}

function selectWeakTags(deterministic: DeterministicAnalysis): string[] {
  const fromWeaknesses = uniqueTags(deterministic.weaknesses.map((weakness) => weakness.tag));
  if (fromWeaknesses.length > 0) return fromWeaknesses;
  return [...deterministic.topicStatistics]
    .filter((topic) => topic.uniqueProblemsAttempted >= 1)
    .sort((a, b) => compareNullableRate(a.solveRate, b.solveRate) || compareText(a.tag, b.tag))
    .slice(0, 3)
    .map((topic) => normalizeTag(topic.tag))
    .filter(Boolean);
}

function filterCandidates(
  problems: NormalizedProblem[],
  weakTags: string[],
  low: number | undefined,
  high: number | undefined,
): NormalizedProblem[] {
  return problems.filter((problem) => {
    if (problem.rating === null) return false;
    if (low !== undefined && problem.rating < low) return false;
    if (high !== undefined && problem.rating > high) return false;
    if (weakTags.length > 0
      && !problem.tags.some((tag) => weakTags.includes(normalizeTag(tag)))) {
      return false;
    }
    return true;
  });
}

function compareCandidates(
  a: NormalizedProblem,
  b: NormalizedProblem,
  weakTags: string[],
  target: number,
): number {
  const overlapDiff = overlapCount(b, weakTags) - overlapCount(a, weakTags);
  if (overlapDiff !== 0) return overlapDiff;
  const distanceDiff = Math.abs((a.rating ?? 0) - target) - Math.abs((b.rating ?? 0) - target);
  if (distanceDiff !== 0) return distanceDiff;
  const solvedA = a.solvedCount ?? -1;
  const solvedB = b.solvedCount ?? -1;
  if (solvedA !== solvedB) return solvedB - solvedA;
  if (a.contestId !== b.contestId) return a.contestId - b.contestId;
  return compareText(a.index, b.index);
}

function overlapCount(problem: NormalizedProblem, weakTags: string[]): number {
  return problem.tags.filter((tag) => weakTags.includes(normalizeTag(tag))).length;
}

function buildTagStats(
  deterministic: DeterministicAnalysis,
): Map<string, { solveRate: number | null; attempted: number | null }> {
  const stats = new Map<string, { solveRate: number | null; attempted: number | null }>();
  for (const topic of deterministic.topicStatistics) {
    const tag = normalizeTag(topic.tag);
    if (!tag) continue;
    stats.set(tag, {
      solveRate: topic.solveRate,
      attempted: topic.uniqueProblemsAttempted,
    });
  }
  for (const weakness of deterministic.weaknesses) {
    const tag = normalizeTag(weakness.tag);
    if (!tag) continue;
    const existing = stats.get(tag);
    stats.set(tag, {
      solveRate: existing?.solveRate ?? weakness.evidence.topicSolveRate,
      attempted: existing?.attempted ?? weakness.evidence.attemptedProblems,
    });
  }
  return stats;
}

function buildReason(
  problem: NormalizedProblem,
  weakTags: string[],
  stats: Map<string, { solveRate: number | null; attempted: number | null }>,
  target: number,
): string {
  const matched = weakTags.filter((tag) => problem.tags.some((problemTag) => normalizeTag(problemTag) === tag));
  const ratingClause = `rating ${problem.rating} fits your current ${target}.`;
  let reason: string;
  if (matched.length === 0) {
    reason = `Unsolved problem rated ${problem.rating} near your current rating.`;
  } else {
    const details = matched.map((tag) => describeTag(tag, stats.get(tag)));
    const label = matched.length === 1 ? `Weak tag ${details[0]}` : `Weak tags ${details.join(', ')}`;
    reason = `${label}; ${ratingClause}`;
  }
  return reason.length <= MAX_REASON_LENGTH ? reason : reason.slice(0, MAX_REASON_LENGTH);
}

function describeTag(
  tag: string,
  stat: { solveRate: number | null; attempted: number | null } | undefined,
): string {
  const parts: string[] = [];
  if (stat?.solveRate !== null && stat?.solveRate !== undefined) {
    parts.push(`${Math.round(stat.solveRate * 100)}% solve rate`);
  }
  if (stat?.attempted !== null && stat?.attempted !== undefined) {
    parts.push(`${stat.attempted} ${stat.attempted === 1 ? 'problem' : 'problems'}`);
  }
  return parts.length === 0 ? `"${tag}"` : `"${tag}" (${parts.join(' over ')})`;
}
function uniqueTags(tags: string[]): string[] {
  return [...new Set(tags.map(normalizeTag).filter(Boolean))];
}
function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase();
}
function compareNullableRate(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}
function compareText(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}
function max(a: number, b: number): number {
  return a > b ? a : b;
}
