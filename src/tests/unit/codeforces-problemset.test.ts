import { CodeforcesHttpClient } from '../../modules/codeforces/codeforces.client';
import { normalizeProblemset } from '../../modules/codeforces/normalizer';
import { codeforcesProblemsetSchema } from '../../modules/codeforces/schemas';
import type { CodeforcesRequestGate } from '../../modules/codeforces/request-gate';

const noWaitGate: CodeforcesRequestGate = { wait: async () => undefined };

describe('Codeforces problemset schema and normalization', () => {
  it('tolerates optional problem fields and rejects invalid contest ids', () => {
    const parsed = codeforcesProblemsetSchema.parse({
      problems: [{
        contestId: 1,
        index: ' A ',
        name: ' A title ',
        rating: 800,
        tags: ['DP', 'dp', 'Math'],
        extra: true,
      }],
      problemStatistics: [{ contestId: 1, index: 'A', solvedCount: 42, extra: true }],
      status: 'OK',
    });
    expect(parsed.problems).toHaveLength(1);
    expect(codeforcesProblemsetSchema.safeParse({
      problems: [{}],
    }).success).toBe(true);
    expect(codeforcesProblemsetSchema.safeParse({
      problems: [{ contestId: 0, index: 'A', name: 'Title' }],
    }).success).toBe(false);
  });

  it('filters malformed problems, caps tags at 20 and keeps nullable ratings', () => {
    const tags = Array.from({ length: 25 }, (_, index) => `T${String(index + 1).padStart(2, '0')}`);
    tags.push('t01', 't02');
    const problems = normalizeProblemset({
      problems: [
        { contestId: 1, index: ' A ', name: ' First ', tags },
        { contestId: 1, index: '   ', name: 'Blank index' },
        { contestId: 1, index: 'B', name: '  ' },
        { index: 'C', name: 'Missing contest' },
        { contestId: 2, name: 'Missing index' },
        { contestId: 2, index: 'D', name: 'Zero rating', rating: 0 },
      ],
      problemStatistics: [
        { contestId: 1, index: 'A', solvedCount: 7 },
        { index: 'A', solvedCount: 9 },
      ],
    });

    expect(problems).toEqual([
      {
        contestId: 1,
        index: 'A',
        identity: '1:A',
        title: 'First',
        rating: null,
        tags: Array.from({ length: 20 }, (_, index) => `t${String(index + 1).padStart(2, '0')}`),
        solvedCount: 7,
      },
      {
        contestId: 2,
        index: 'D',
        identity: '2:D',
        title: 'Zero rating',
        rating: null,
        tags: [],
        solvedCount: null,
      },
    ]);
  });

  it('merges statistics by identity and normalizes tags, titles and indexes', () => {
    const problems = normalizeProblemset({
      problems: [
        { contestId: 1, index: ' A ', name: ' First ', rating: 800, tags: ['DP', 'dp', 'Math'] },
        { contestId: 1, index: 'B', name: 'Second', tags: [] },
      ],
      problemStatistics: [{ contestId: 1, index: 'A', solvedCount: 10 }],
    });

    expect(problems).toEqual([
      {
        contestId: 1,
        index: 'A',
        identity: '1:A',
        title: 'First',
        rating: 800,
        tags: ['dp', 'math'],
        solvedCount: 10,
      },
      {
        contestId: 1,
        index: 'B',
        identity: '1:B',
        title: 'Second',
        rating: null,
        tags: [],
        solvedCount: null,
      },
    ]);
  });

  it('fetches and parses the problemset through the client', async () => {
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(new Response(JSON.stringify({
        status: 'OK',
        result: {
          problems: [{
            contestId: 1900,
            index: 'C',
            name: 'Graph Problem',
            rating: 1500,
            tags: ['graphs', 'DFS'],
          }],
          problemStatistics: [{ contestId: 1900, index: 'C', solvedCount: 500 }],
        },
      }), { status: 200 }));
    const client = new CodeforcesHttpClient({ fetcher, gate: noWaitGate });

    const result = await client.getProblemset(new AbortController().signal);

    expect(result).toEqual([{
      contestId: 1900,
      index: 'C',
      identity: '1900:C',
      title: 'Graph Problem',
      rating: 1500,
      tags: ['dfs', 'graphs'],
      solvedCount: 500,
    }]);
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('/problemset.problems');
  });
});
