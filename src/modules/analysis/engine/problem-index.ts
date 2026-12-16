import { isDeepStrictEqual } from 'node:util';
import { AnalysisError } from '../../../utils/application-error';
import type { NormalizedSubmission } from '../../codeforces/normalizer';

export interface ProblemRecord {
  identity: string;
  submissions: NormalizedSubmission[];
  tags: Set<string>;
  rating: number | null;
}

export function uniqueSubmissions(input: NormalizedSubmission[]): NormalizedSubmission[] {
  const byId = new Map<number, NormalizedSubmission>();
  for (const submission of input) {
    const previous = byId.get(submission.id);
    if (previous && !isDeepStrictEqual(previous, submission)) {
      throw new AnalysisError('CONFLICTING_SUBMISSION_ID');
    }
    byId.set(submission.id, submission);
  }
  return [...byId.values()].sort(compareSubmissions);
}

export function indexProblems(submissions: NormalizedSubmission[]): Map<string, ProblemRecord> {
  const problems = new Map<string, ProblemRecord>();
  for (const submission of submissions) {
    if (!submission.problemIdentity) continue;
    let problem = problems.get(submission.problemIdentity);
    if (!problem) {
      problem = { identity: submission.problemIdentity, submissions: [], tags: new Set(), rating: null };
      problems.set(submission.problemIdentity, problem);
    }
    problem.submissions.push(submission);
    submission.tags.forEach((tag) => problem.tags.add(tag));
    if (problem.rating === null && Number.isInteger(submission.rating)) problem.rating = submission.rating;
  }
  return problems;
}

export function compareSubmissions(left: NormalizedSubmission, right: NormalizedSubmission): number {
  return left.creationTimeSeconds - right.creationTimeSeconds || left.id - right.id;
}
