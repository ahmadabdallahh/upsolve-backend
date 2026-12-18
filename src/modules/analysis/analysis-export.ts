import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';

function percent(value: number | null): string {
  return value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

function csvCell(value: string | number | boolean | null): string {
  if (value === null) return '';
  const text = String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function formatReportMarkdown(report: AnalysisReportV1): string {
  const lines = [
    `# Codeforces Analysis - ${report.profile.handle}`,
    '',
    `Generated: ${report.metadata.generatedAt}`,
    '',
  ];
  appendProfile(lines, report);
  appendActivity(lines, report);
  appendTable(lines, 'Topics', 'Tag', report.topicStatistics.map((topic) => [
    topic.tag, topic.uniqueProblemsAttempted, topic.uniqueProblemsSolved, percent(topic.solveRate),
  ]));
  appendTable(lines, 'Difficulty', 'Bucket', report.difficultyStatistics.map((bucket) => [
    bucket.label, bucket.attemptedProblems, bucket.solvedProblems, percent(bucket.solveRate),
  ]));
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

function appendTable(lines: string[], title: string, firstColumn: string, rows: Array<Array<string | number>>): void {
  lines.push(`## ${title}`, '', `| ${firstColumn} | Attempted | Solved | Solve rate |`, '|---|---|---|---|');
  for (const row of rows) lines.push(`| ${row.join(' | ')} |`);
  lines.push('');
}

function appendSignals(lines: string[], report: AnalysisReportV1): void {
  lines.push('## Strengths', '');
  for (const item of report.strengths) lines.push(`- ${item.tag}`);
  lines.push('', '## Growth areas', '');
  for (const item of report.weaknesses) lines.push(`- ${item.tag}`);
  lines.push('');
}

function appendInterpretations(lines: string[], report: AnalysisReportV1): void {
  const { interpretations } = report;
  lines.push('## Performance', '', interpretations.performance.summary);
  for (const item of interpretations.performance.observations) {
    lines.push(`- ${item.metricPath}: ${item.observation}`);
  }
  lines.push('', '## Topics interpretation', '', interpretations.topics.summary);
  for (const item of interpretations.topics.insights) lines.push(`- ${item.tag} (${item.classification}): ${item.explanation}`);
  lines.push('', '## Difficulty interpretation', '', interpretations.difficulty.summary);
  for (const item of interpretations.difficulty.insights) {
    lines.push(`- ${item.bucket} (${item.classification}): ${item.explanation}`);
  }
  lines.push('', '## Consistency', '', interpretations.consistency.summary);
  for (const item of interpretations.consistency.observations) {
    lines.push(`- ${item.metricPath}: ${item.observation}`);
  }
  lines.push('', '## Recommendations', '');
  for (const item of interpretations.recommendations.items) {
    lines.push(`- [${item.priority}] ${item.title}: ${item.action} (${item.rationale})`);
  }
}

export function formatReportCsv(report: AnalysisReportV1): string {
  const rows: Array<[string, string, string, string | number | null]> = [];
  const add = (section: string, label: string, metric: string, value: string | number | boolean | null) => {
    rows.push([section, label, metric, value === null ? null : typeof value === 'boolean' ? String(value) : value]);
  };
  add('profile', report.profile.handle, 'rating', report.profile.rating);
  add('profile', report.profile.handle, 'maxRating', report.profile.maxRating);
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
  const header = ['section', 'label', 'metric', 'value'].join(',');
  const body = rows.map((row) => row.map(csvCell).join(','));
  return `${[header, ...body].join('\n')}\n`;
}
