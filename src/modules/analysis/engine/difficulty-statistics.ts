import type { DifficultyStatistic } from './analysis.types';
import { ratio } from './numeric';
import type { ProblemRecord } from './problem-index';

export function calculateDifficulty(problems: Map<string, ProblemRecord>): DifficultyStatistic[] {
  const buckets = new Map<string, { min: number | null; max: number | null; unrated: boolean; attempted: number; solved: number }>();
  for (const problem of problems.values()) {
    const bucket = difficultyBucket(problem.rating);
    const current = buckets.get(bucket.label) ?? {
      min: bucket.min,
      max: bucket.max,
      unrated: bucket.unrated,
      attempted: 0,
      solved: 0,
    };
    current.attempted += 1;
    if (problem.submissions.some(({ verdict }) => verdict === 'accepted')) current.solved += 1;
    buckets.set(bucket.label, current);
  }

  return [...buckets.entries()].sort(([left], [right]) => difficultyOrder(left) - difficultyOrder(right))
    .map(([label, stats]) => ({
      label,
      minRating: stats.min,
      maxRatingExclusive: stats.max,
      isUnrated: stats.unrated,
      attemptedProblems: stats.attempted,
      solvedProblems: stats.solved,
      solveRate: ratio(stats.solved, stats.attempted),
    }));
}

function difficultyBucket(rating: number | null): { label: string; min: number | null; max: number | null; unrated: boolean } {
  if (rating === null) return { label: 'unrated', min: null, max: null, unrated: true };
  if (rating < 800) return { label: '<800', min: null, max: null, unrated: false };
  if (rating >= 3600) return { label: '3600+', min: 3600, max: null, unrated: false };
  const min = Math.floor(rating / 200) * 200;
  return { label: `${min}-${min + 199}`, min, max: min + 200, unrated: false };
}

function difficultyOrder(label: string): number {
  if (label === '<800') return -1;
  if (label === 'unrated') return Number.MAX_SAFE_INTEGER;
  return Number.parseInt(label, 10);
}
