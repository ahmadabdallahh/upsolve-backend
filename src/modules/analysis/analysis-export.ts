import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';
import { csvCell } from '../../utils/csv';

function percent(value: number | null): string {
  return value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

// Escape untrusted/free text for inline Markdown: HTML entities, table pipes,
// newlines, backslashes, and common Markdown metacharacters.
export function escapeMarkdown(value: string): string {
  let result = value.replace(/\r\n?|\n|\t/g, ' ');
  result = result.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  result = result.replace(/([\\`*_{}\[\]()#!|~])/g, '\\$1');
  return result;
}

export function formatReportMarkdown(report: AnalysisReportV1): string {
  const lines = [
    `# Codeforces Analysis - ${escapeMarkdown(report.profile.handle)}`,
    '',
    `Generated: ${report.metadata.generatedAt}`,
  ];
  if (report.metadata.selection) {
    lines.push(`Selection: ${JSON.stringify(report.metadata.selection)}`);
  }
  lines.push('');
  appendProfile(lines, report);
  appendActivity(lines, report);
  appendTable(lines, 'Topics', ['Tag', 'Attempted', 'Solved', 'Solve rate'], report.topicStatistics.map((topic) => [
    topic.tag, topic.uniqueProblemsAttempted, topic.uniqueProblemsSolved, percent(topic.solveRate),
  ]));
  appendTable(lines, 'Difficulty', ['Bucket', 'Attempted', 'Solved', 'Solve rate'], report.difficultyStatistics.map((bucket) => [
    bucket.label, bucket.attemptedProblems, bucket.solvedProblems, percent(bucket.solveRate),
  ]));
  appendTable(lines, 'Languages', ['Language', 'Submissions', 'Accepted', 'Solved', 'Acceptance rate'], report.languageStatistics.map((language) => [
    language.language,
    language.submissionCount,
    language.acceptedSubmissionCount,
    language.uniqueProblemsSolved,
    percent(language.submissionAcceptanceRate),
  ]));
  appendTopicStrength(lines, report);
  appendRecommendedProblems(lines, report);
  appendSignals(lines, report);
  appendInterpretations(lines, report);
  return `${lines.join('\n')}\n`;
}

function appendProfile(lines: string[], report: AnalysisReportV1): void {
  const { profile } = report;
  lines.push('## Profile', '');
  lines.push(`- Rank: ${profile.rank ?? 'n/a'}`);
  lines.push(`- Max rank: ${profile.maxRank ?? 'n/a'}`);
  lines.push(`- Rating: ${profile.rating ?? 'n/a'}`);
  lines.push(`- Max rating: ${profile.maxRating ?? 'n/a'}`, '');
}

function appendActivity(lines: string[], report: AnalysisReportV1): void {
  const metrics = report.activityMetrics;
  lines.push('## Activity', '');
  lines.push(`- Submissions: ${metrics.submissionCount}`);
  lines.push(`- Accepted submissions: ${metrics.acceptedSubmissionCount}`);
  lines.push(`- Unique problems solved: ${metrics.uniqueProblemsSolved}`);
  lines.push(`- Acceptance rate: ${percent(metrics.submissionAcceptanceRate)}`, '');
}

function appendTable(
  lines: string[],
  title: string,
  headers: string[],
  rows: Array<Array<string | number>>,
): void {
  lines.push(
    `## ${title}`,
    '',
    `| ${headers.join(' | ')} |`,
    `|${headers.map(() => '---').join('|')}|`,
  );
  for (const row of rows) {
    lines.push(`| ${row.map((cell) => escapeMarkdown(String(cell))).join(' | ')} |`);
  }
  lines.push('');
}

function appendTopicStrength(lines: string[], report: AnalysisReportV1): void {
  const entries = report.topicStrengthMap ?? [];
  if (entries.length === 0) return;
  appendTable(
    lines,
    'Topic strength',
    ['Tag', 'State', 'Attempted', 'Solved', 'Solve rate', 'Recent rate', 'Earlier rate', 'Trend delta'],
    entries.map((entry) => [
      entry.tag,
      entry.state,
      entry.attemptedProblems,
      entry.solvedProblems,
      percent(entry.solveRate),
      percent(entry.recentAcceptanceRate),
      percent(entry.earlierAcceptanceRate),
      percent(entry.trendDelta),
    ]),
  );
}

function appendRecommendedProblems(lines: string[], report: AnalysisReportV1): void {
  const recommended = report.recommendedProblems ?? [];
  if (recommended.length === 0) return;
  lines.push('## Recommended problems', '');
  for (const item of recommended) {
    const tags = item.tags.length > 0
      ? ` Tags: ${item.tags.map(escapeMarkdown).join(', ')}.`
      : '';
    lines.push(
      `- [${escapeMarkdown(item.title)}](${escapeMarkdown(item.url)}) (${item.contestId}/${escapeMarkdown(item.problemIndex)}, rating ${item.rating ?? 'n/a'}): ${escapeMarkdown(item.reason)}${tags}`,
    );
  }
  lines.push('');
}

function appendSignals(lines: string[], report: AnalysisReportV1): void {
  lines.push('## Strengths', '');
  for (const item of report.strengths) lines.push(`- ${escapeMarkdown(item.tag)}`);
  lines.push('', '## Growth areas', '');
  for (const item of report.weaknesses) lines.push(`- ${escapeMarkdown(item.tag)}`);
  lines.push('');
}

function appendInterpretations(lines: string[], report: AnalysisReportV1): void {
  const { interpretations } = report;
  lines.push('## Performance', '', escapeMarkdown(interpretations.performance.summary));
  for (const item of interpretations.performance.observations) {
    lines.push(`- ${escapeMarkdown(item.metricPath)}: ${escapeMarkdown(item.observation)}`);
  }
  lines.push('', '## Topics interpretation', '', escapeMarkdown(interpretations.topics.summary));
  for (const item of interpretations.topics.insights) {
    lines.push(`- ${escapeMarkdown(item.tag)} (${escapeMarkdown(item.classification)}): ${escapeMarkdown(item.explanation)}`);
  }
  lines.push('', '## Difficulty interpretation', '', escapeMarkdown(interpretations.difficulty.summary));
  for (const item of interpretations.difficulty.insights) {
    lines.push(`- ${escapeMarkdown(item.bucket)} (${escapeMarkdown(item.classification)}): ${escapeMarkdown(item.explanation)}`);
  }
  lines.push('', '## Consistency', '', escapeMarkdown(interpretations.consistency.summary));
  for (const item of interpretations.consistency.observations) {
    lines.push(`- ${escapeMarkdown(item.metricPath)}: ${escapeMarkdown(item.observation)}`);
  }
  lines.push('', '## Recommendations', '');
  for (const item of interpretations.recommendations.items) {
    lines.push(`- [${escapeMarkdown(item.priority)}] ${escapeMarkdown(item.title)}: ${escapeMarkdown(item.action)} (${escapeMarkdown(item.rationale)})`);
  }
}

export function formatReportCsv(report: AnalysisReportV1): string {
  const rows: Array<[string, string, string, string | number | null]> = [];
  const add = (section: string, label: string, metric: string, value: string | number | boolean | null) => {
    rows.push([section, label, metric, value === null ? null : typeof value === 'boolean' ? String(value) : value]);
  };
  add('profile', report.profile.handle, 'rating', report.profile.rating);
  add('profile', report.profile.handle, 'maxRating', report.profile.maxRating);
  if (report.metadata.selection) {
    add('metadata', report.profile.handle, 'selection', JSON.stringify(report.metadata.selection));
  }
  add('activity', 'overall', 'submissionCount', report.activityMetrics.submissionCount);
  add('activity', 'overall', 'acceptedSubmissionCount', report.activityMetrics.acceptedSubmissionCount);
  add('activity', 'overall', 'uniqueProblemsSolved', report.activityMetrics.uniqueProblemsSolved);
  add('activity', 'overall', 'submissionAcceptanceRate', report.activityMetrics.submissionAcceptanceRate);
  for (const topic of report.topicStatistics) {
    add('topic', topic.tag, 'attemptedProblems', topic.uniqueProblemsAttempted);
    add('topic', topic.tag, 'solvedProblems', topic.uniqueProblemsSolved);
    add('topic', topic.tag, 'solveRate', topic.solveRate);
  }
  for (const bucket of report.difficultyStatistics) {
    add('difficulty', bucket.label, 'attemptedProblems', bucket.attemptedProblems);
    add('difficulty', bucket.label, 'solvedProblems', bucket.solvedProblems);
    add('difficulty', bucket.label, 'solveRate', bucket.solveRate);
  }
  for (const language of report.languageStatistics) {
    add('language', language.language, 'submissionCount', language.submissionCount);
    add('language', language.language, 'acceptedSubmissionCount', language.acceptedSubmissionCount);
    add('language', language.language, 'uniqueProblemsSolved', language.uniqueProblemsSolved);
    add('language', language.language, 'submissionAcceptanceRate', language.submissionAcceptanceRate);
  }
  for (const entry of report.topicStrengthMap ?? []) {
    add('topicStrength', entry.tag, 'state', entry.state);
    add('topicStrength', entry.tag, 'solveRate', entry.solveRate);
    add('topicStrength', entry.tag, 'attemptedProblems', entry.attemptedProblems);
    add('topicStrength', entry.tag, 'solvedProblems', entry.solvedProblems);
    add('topicStrength', entry.tag, 'recentAcceptanceRate', entry.recentAcceptanceRate);
    add('topicStrength', entry.tag, 'earlierAcceptanceRate', entry.earlierAcceptanceRate);
    add('topicStrength', entry.tag, 'recentSubmissionCount', entry.recentSubmissionCount);
    add('topicStrength', entry.tag, 'trendDelta', entry.trendDelta);
  }
  for (const problem of report.recommendedProblems ?? []) {
    add('recommendedProblem', problem.problemIdentity, 'title', problem.title);
    add('recommendedProblem', problem.problemIdentity, 'rating', problem.rating);
    add('recommendedProblem', problem.problemIdentity, 'tags', problem.tags.join(' '));
    add('recommendedProblem', problem.problemIdentity, 'reason', problem.reason);
    add('recommendedProblem', problem.problemIdentity, 'url', problem.url);
  }
  const header = ['section', 'label', 'metric', 'value'].join(',');
  const body = rows.map((row) => row.map(csvCell).join(','));
  return `${[header, ...body].join('\n')}\n`;
}
