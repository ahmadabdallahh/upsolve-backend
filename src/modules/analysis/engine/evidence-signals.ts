import type { EvidenceSignal, TopicStatistic } from './analysis.types';

export const SIGNAL_SAMPLE_MINIMUM = 5;
export const SIGNAL_WEAKNESS_MINIMUM_RATIO = 0.02;
export const SIGNAL_DIFFERENCE = 0.15;
export const SIGNAL_ABSOLUTE_STRENGTH_RATE = 0.6;
const SIGNAL_EPSILON = 1e-12;

export function minimumWeaknessAttempts(totalProblems = 0): number {
  return Math.max(
    SIGNAL_SAMPLE_MINIMUM,
    Math.ceil(totalProblems * SIGNAL_WEAKNESS_MINIMUM_RATIO),
  );
}

// Why: at a 95% overall solve rate a fixed +15pp band is impossible; scale the band to the headroom left.
export function strengthDifferenceBand(overallRate: number): number {
  return Math.min(SIGNAL_DIFFERENCE, Math.max(0, 1 - overallRate));
}

export function classifyEvidenceSignal(
  attemptedProblems: number,
  topicSolveRate: number,
  overallSolveRate: number | null,
  totalProblems = 0,
): EvidenceSignal['classification'] | null {
  if (overallSolveRate === null || attemptedProblems < SIGNAL_SAMPLE_MINIMUM) return null;
  const difference = topicSolveRate - overallSolveRate;
  if (attemptedProblems >= minimumWeaknessAttempts(totalProblems)
    && difference <= -SIGNAL_DIFFERENCE + SIGNAL_EPSILON) {
    return 'growth_area';
  }
  if (difference >= strengthDifferenceBand(overallSolveRate) - SIGNAL_EPSILON
    || topicSolveRate >= SIGNAL_ABSOLUTE_STRENGTH_RATE - SIGNAL_EPSILON) {
    return 'relative_strength';
  }
  return null;
}

export function calculateSignals(
  topics: TopicStatistic[],
  overallRate: number | null,
  totalProblems = 0,
): {
  strengths: EvidenceSignal[];
  weaknesses: EvidenceSignal[];
} {
  const strengths: EvidenceSignal[] = [];
  const weaknesses: EvidenceSignal[] = [];
  if (overallRate === null) return { strengths, weaknesses };

  for (const topic of topics) {
    if (topic.uniqueProblemsAttempted < SIGNAL_SAMPLE_MINIMUM || topic.solveRate === null) continue;
    const difference = topic.solveRate - overallRate;
    const classification = classifyEvidenceSignal(
      topic.uniqueProblemsAttempted,
      topic.solveRate,
      overallRate,
      totalProblems,
    );
    if (classification === null) continue;
    const signal: EvidenceSignal = {
      tag: topic.tag,
      classification,
      evidence: {
        attemptedProblems: topic.uniqueProblemsAttempted,
        topicSolveRate: topic.solveRate,
        overallSolveRate: overallRate,
        differenceFromOverall: difference,
      },
    };
    if (classification === 'relative_strength') strengths.push(signal);
    else weaknesses.push(signal);
  }
  return { strengths, weaknesses };
}
