import { formatReportCsv, formatReportMarkdown } from '../../modules/analysis/analysis-export';
import { formatReportPdf } from '../../modules/analysis/analysis-pdf';
import { buildAnalysisExport } from '../../modules/analysis/analysis-report-access';
import type { AnalysisReportV1 } from '../../modules/analysis/engine/schemas/analysis-report.schema';

const report = {
  schemaVersion: '1.0.0',
  metadata: {
    analysisId: 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c',
    generatedAt: '2026-01-03T10:16:00.000Z',
    analysisWindow: { startAt: null, endAt: null },
    source: { provider: 'codeforces', handle: 'tourist', submissionsFetched: 0, ratingChangesFetched: 0 },
    metricVersion: '1.0.0',
    ai: { provider: 'google-genai', model: 'gemini-test', promptVersion: '1.1.0' },
  },
  analysisWindow: { startAt: null, endAt: null },
  profile: {
    handle: 'tourist',
    rank: null,
    maxRank: null,
    rating: 1500,
    maxRating: 1600,
    contribution: null,
    friendOfCount: null,
    registrationTimeSeconds: null,
  },
  activityMetrics: {
    submissionCount: 10,
    acceptedSubmissionCount: 6,
    failedSubmissionCount: 4,
    unjudgedSubmissionCount: 0,
    nonAcceptedSubmissionCount: 4,
    uniqueProblemsAttempted: 5,
    uniqueProblemsSolved: 3,
    activeDays: 2,
    observedDays: 7,
    submissionAcceptanceRate: 0.6,
    uniqueProblemSolveRate: 0.6,
  },
  performanceMetrics: {
    averageAcceptedAttemptsPerSolvedProblem: null,
    medianAcceptedAttemptsPerSolvedProblem: null,
    averageSolveDurationSeconds: null,
    contestCount: 0,
  },
  topicStatistics: [{
    tag: 'dp',
    submissionCount: 5,
    acceptedSubmissionCount: 3,
    uniqueProblemsAttempted: 2,
    uniqueProblemsSolved: 1,
    solveRate: 0.5,
  }],
  difficultyStatistics: [],
  consistencyMetrics: {
    activeDays: 2,
    observedDays: 7,
    longestActiveStreakDays: 1,
    activeDayRatio: 0.28,
    averageSubmissionsPerActiveDay: 5,
    medianDaysBetweenActiveDays: 1,
  },
  languageStatistics: [],
  ratingProgression: [],
  strengths: [],
  weaknesses: [],
  interpretations: {
    performance: { summary: 'Performance summary.', observations: [] },
    topics: { summary: 'Topics summary.', insights: [] },
    difficulty: { summary: 'Difficulty summary.', insights: [] },
    consistency: { summary: 'Consistency summary.', observations: [] },
    recommendations: { items: [] },
  },
} as unknown as AnalysisReportV1;

describe('analysis exports', () => {
  it('renders markdown report with profile, topic table, and interpretations', () => {
    const markdown = formatReportMarkdown(report);
    expect(markdown).toContain('# Codeforces Analysis - tourist');
    expect(markdown).toContain('| dp | 2 | 1 | 50.0% |');
    expect(markdown).toContain('Performance summary.');
  });

  it('renders csv rows and escapes values', () => {
    const csv = formatReportCsv(report);
    expect(csv).toContain('section,label,metric,value');
    expect(csv).toContain('profile,tourist,rating,1500');
    expect(csv).toContain('topic,dp,solveRate,0.5');
  });

  it('prefixes formula-leading csv cells with a quote', () => {
    const injected = {
      ...report,
      profile: { ...report.profile, handle: '-tourist' },
      topicStatistics: [{ ...report.topicStatistics[0], tag: '=1+1' }],
    } as unknown as AnalysisReportV1;
    const csv = formatReportCsv(injected);
    expect(csv).toContain("profile,'-tourist,rating,1500");
    expect(csv).toContain("topic,'=1+1,attemptedProblems,2");
  });

  it('builds a pdf export result with application/pdf content type', () => {
    const result = buildAnalysisExport('a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c', 'pdf', report);
    expect(result).toMatchObject({
      contentType: 'application/pdf',
      filename: 'analysis-a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c.pdf',
    });
    expect(Buffer.isBuffer(result.body)).toBe(true);
    expect((result.body as Buffer).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });


  it('escapes Markdown/HTML metacharacters, pipes, and newlines from AI free text', () => {
    const injected = {
      ...report,
      topicStatistics: [{ ...report.topicStatistics[0], tag: 'dp|pipe' }],
      interpretations: {
        ...report.interpretations,
        performance: {
          summary: '# Heading\n<img src=x> | a | *b* [link](https://evil.example)',
          observations: [{
            metricPath: 'performanceMetrics.contestCount',
            observation: 'Line one\nLine two | `code`',
          }],
        },
        recommendations: {
          items: [{
            title: '<script>alert(1)</script> | *x*',
            action: 'Do [this](https://evil.example)\nnext',
            rationale: 'a & b > c',
            priority: 'high',
            evidenceMetricPaths: ['activityMetrics.submissionCount'],
          }],
        },
      },
    } as unknown as AnalysisReportV1;

    const markdown = formatReportMarkdown(injected);
    expect(markdown).toContain('\\# Heading &lt;img src=x&gt; \\| a \\| \\*b\\* \\[link\\]\\(https://evil.example\\)');
    expect(markdown).toContain('Line one Line two \\| \\`code\\`');
    expect(markdown).toContain('| dp\\|pipe | 2 | 1 | 50.0% |');
    expect(markdown).toContain('&lt;script&gt;alert\\(1\\)&lt;/script&gt; \\| \\*x\\*');
    expect(markdown).toContain('a &amp; b &gt; c');
    expect(markdown).not.toContain('<img');
    expect(markdown).not.toContain('<script>');
  });

  it('writes WinAnsi accented Latin text without question-mark replacement', () => {
    const accented = {
      ...report,
      interpretations: {
        ...report.interpretations,
        performance: { summary: 'Résumé café naïve señor piñata', observations: [] },
      },
    } as unknown as AnalysisReportV1;
    const result = buildAnalysisExport('a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c', 'pdf', accented);
    const pdf = (result.body as Buffer).toString('latin1');
    expect(pdf).toContain('R\xE9sum\xE9 caf\xE9 na\xEFve se\xF1or pi\xF1ata');
    expect(pdf).not.toContain('R?sum?');
    expect(result.warnings).toBeUndefined();
  });

  it('warns explicitly when PDF text contains characters outside WinAnsi', () => {
    const arabic = {
      ...report,
      interpretations: {
        ...report.interpretations,
        performance: { summary: 'مرحبا بالعالم', observations: [] },
      },
    } as unknown as AnalysisReportV1;
    const result = buildAnalysisExport('a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c', 'pdf', arabic);
    expect(result.warnings?.join(' ')).toContain('PDF_UNICODE_UNSUPPORTED');
    const pdf = (result.body as Buffer).toString('latin1');
    expect(pdf).toMatch(/\?+ /);
  });

  it('renders a valid pdf with markdown content and escaped characters', () => {
    const pdf = formatReportPdf(report).toString('latin1');
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf).toContain('tourist');
    expect(pdf).toContain('Performance summary.');
    expect(pdf).toContain('xref');
    expect(pdf).toContain('trailer');
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);

    const special = {
      ...report,
      profile: { ...report.profile, handle: 'tourist' },
      interpretations: {
        ...report.interpretations,
        performance: { summary: 'Balance (x) and C:\\dir', observations: [] },
      },
    } as unknown as AnalysisReportV1;
    const specialPdf = formatReportPdf(special).toString('latin1');
    expect(specialPdf).toContain('(Balance \\(x\\) and C:\\\\dir) Tj T*');
  });

  it('maps common unicode punctuation to ascii before escaping', () => {
    const unicode = {
      ...report,
      interpretations: {
        ...report.interpretations,
        performance: {
          summary: '\u2018Smart quotes\u2019 \u2014 dash \u2013 range \u2026',
          observations: [],
        },
      },
    } as unknown as AnalysisReportV1;
    const pdf = formatReportPdf(unicode).toString('latin1');
    expect(pdf).toContain("('Smart quotes' - dash - range ...) Tj T*");
  });

  it('writes valid text operands and xref offsets', () => {
    const pdf = formatReportPdf(report);
    const text = pdf.toString('latin1');

    const textLines = text.split('\n').filter((line) => line.includes('Tj T*'));
    expect(textLines.length).toBeGreaterThan(0);
    for (const line of textLines) {
      expect(line).toMatch(/^\((?:\\.|[^\\)])*\) Tj T\*$/);
    }

    const startxref = Number(/startxref\n(\d+)\n%%EOF\n?$/.exec(text)?.[1]);
    expect(startxref).toBeGreaterThan(0);
    expect(text.slice(startxref)).toMatch(/^xref\n0 \d+\n/);
    const offsets = [...text.slice(startxref).matchAll(/^(\d{10}) 00000 n $/gm)]
      .map((match) => Number(match[1]));
    expect(offsets.length).toBeGreaterThan(0);
    offsets.forEach((offset, index) => {
      expect(text.slice(offset)).toMatch(new RegExp(`^${index + 1} 0 obj\\n`));
    });
  });

  it('renders selection metadata, languages, topic strength, and recommended problems', () => {
    const scoped = {
      ...report,
      metadata: { ...report.metadata, selection: { contestIds: [10, 20] } },
      languageStatistics: [{
        language: 'GNU C++20',
        submissionCount: 4,
        acceptedSubmissionCount: 2,
        uniqueProblemsSolved: 1,
        submissionAcceptanceRate: 0.5,
      }],
      topicStrengthMap: [{
        tag: 'dp',
        state: 'weak',
        solveRate: 0.5,
        attemptedProblems: 2,
        solvedProblems: 1,
        recentAcceptanceRate: 0.5,
        earlierAcceptanceRate: null,
        recentSubmissionCount: 1,
        trendDelta: null,
      }],
      recommendedProblems: [{
        contestId: 1900,
        problemIndex: 'C',
        problemIdentity: '1900:C',
        title: 'Graph Problem',
        rating: 1500,
        tags: ['graphs'],
        reason: 'Weak tag "graphs" fits your rating.',
        url: 'https://codeforces.com/problemset/problem/1900/C',
      }],
    } as unknown as AnalysisReportV1;

    const markdown = formatReportMarkdown(scoped);
    expect(markdown).toContain('Selection: {"contestIds":[10,20]}');
    expect(markdown).toContain('| GNU C++20 | 4 | 2 | 1 | 50.0% |');
    expect(markdown).toContain('## Topic strength');
    expect(markdown).toContain('| dp | weak | 2 | 1 | 50.0% | 50.0% | n/a | n/a |');
    expect(markdown).toContain('## Recommended problems');
    expect(markdown).toContain('[Graph Problem](https://codeforces.com/problemset/problem/1900/C)');

    const csv = formatReportCsv(scoped);
    expect(csv).toContain('metadata,tourist,selection,"{""contestIds"":[10,20]}"');
    expect(csv).toContain('language,GNU C++20,submissionCount,4');
    expect(csv).toContain('language,GNU C++20,submissionAcceptanceRate,0.5');
    expect(csv).toContain('topicStrength,dp,state,weak');
    expect(csv).toContain('topicStrength,dp,trendDelta,');
    expect(csv).toContain('recommendedProblem,1900:C,title,Graph Problem');
    expect(csv).toContain('recommendedProblem,1900:C,url,https://codeforces.com/problemset/problem/1900/C');

    expect(formatReportPdf(scoped).toString('latin1')).toContain('Selection: {"contestIds":[10,20]}');
  });

  it('omits selection metadata from full-history exports', () => {
    expect(formatReportMarkdown(report)).not.toContain('Selection:');
    expect(formatReportCsv(report)).not.toContain('metadata,tourist,selection');
  });

  it('paginates long pdf content across multiple pages', () => {
    const long = {
      ...report,
      interpretations: {
        ...report.interpretations,
        performance: {
          summary: Array.from({ length: 160 }, (_, i) => `Long observation line ${i}`).join('\n'),
          observations: [],
        },
      },
    } as unknown as AnalysisReportV1;
    const pdf = formatReportPdf(long).toString('latin1');
    const pages = pdf.match(/\/Type \/Page\b/g)?.length ?? 0;
    const count = Number(pdf.match(/\/Count (\d+)/)?.[1]);
    expect(pages).toBeGreaterThan(1);
    expect(count).toBe(pages);
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
  });
});
