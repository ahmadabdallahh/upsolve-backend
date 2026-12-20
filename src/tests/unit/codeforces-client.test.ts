import { CodeforcesHttpClient } from '../../modules/codeforces/codeforces.client';
import type { CodeforcesRequestGate } from '../../modules/codeforces/request-gate';
import { CONTEST_LOAD_TIMEOUT_MS } from '../../modules/contests/contest.service';

const noWaitGate: CodeforcesRequestGate = { wait: async () => undefined };

function okEnvelope(result: unknown): Response {
  return new Response(JSON.stringify({ status: 'OK', result }), { status: 200 });
}

describe('CodeforcesHttpClient', () => {
  it('treats a successful empty submission history as valid data', async () => {
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(okEnvelope([]));
    const client = new CodeforcesHttpClient({ fetcher, gate: noWaitGate });

    await expect(client.getUserStatus('tourist', new AbortController().signal)).resolves.toEqual([]);
  });

  it('does not turn a failed upstream response into empty history', async () => {
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>().mockResolvedValue(
      new Response(JSON.stringify({
        status: 'FAILED',
        comment: 'Call failed',
      }), { status: 200 }),
    );
    const client = new CodeforcesHttpClient({ fetcher, gate: noWaitGate });

    await expect(client.getUserStatus('tourist', new AbortController().signal))
      .rejects.toMatchObject({ code: 'CODEFORCES_UNAVAILABLE' });
  });

  it('retries a transient server error before returning profile data', async () => {
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(okEnvelope([{
        handle: 'tourist',
        rating: 3200,
        maxRating: 4000,
      }]));
    const client = new CodeforcesHttpClient({
      fetcher,
      gate: noWaitGate,
      wait: async () => undefined,
      random: () => 0,
    });

    await expect(client.getUserInfo('tourist', new AbortController().signal))
      .resolves.toMatchObject({ handle: 'tourist', rating: 3200 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('maps a missing Codeforces profile to a not-found error', async () => {
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>().mockResolvedValue(
      new Response(JSON.stringify({ status: 'FAILED', comment: 'User not found' }), { status: 200 }),
    );
    const client = new CodeforcesHttpClient({ fetcher, gate: noWaitGate, wait: async () => undefined });

    await expect(client.getUserInfo('unknown', new AbortController().signal))
      .rejects.toMatchObject({ status: 404, code: 'CODEFORCES_PROFILE_NOT_FOUND' });
  });

  it('maps Codeforces HTTP 400 missing-profile responses to a not-found error', async () => {
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>().mockResolvedValue(
      new Response(JSON.stringify({
        status: 'FAILED',
        comment: 'handles: User with handle unknown not found',
      }), { status: 400 }),
    );
    const client = new CodeforcesHttpClient({ fetcher, gate: noWaitGate });

    await expect(client.getUserInfo('unknown', new AbortController().signal))
      .rejects.toMatchObject({ status: 404, code: 'CODEFORCES_PROFILE_NOT_FOUND' });
  });

  it('returns more than 50,000 submissions without a history limit error', async () => {
    const total = 50_001;
    const items = Array.from({ length: total }, (_, index) => submission(index + 1));
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockImplementation(async (input) => {
        const url = new URL(String(input));
        const from = Number(url.searchParams.get('from'));
        const count = Number(url.searchParams.get('count'));
        return okEnvelope(items.slice(from - 1, from - 1 + count));
      });
    const client = new CodeforcesHttpClient({ fetcher, gate: noWaitGate });

    const result = await client.getUserStatus('tourist', new AbortController().signal);

    expect(result).toHaveLength(total);
    expect(result[total - 1]?.id).toBe(total);
    expect(fetcher).toHaveBeenCalledTimes(11);
  });

  it('keeps 50k pagination within the contest load deadline', async () => {
    const total = 50_001;
    const items = Array.from({ length: total }, (_, index) => submission(index + 1));
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockImplementation(async (input) => {
        const url = new URL(String(input));
        const from = Number(url.searchParams.get('from'));
        const count = Number(url.searchParams.get('count'));
        return okEnvelope(items.slice(from - 1, from - 1 + count));
      });
    const gate = { wait: jest.fn(async () => undefined) };
    const client = new CodeforcesHttpClient({ fetcher, gate });

    await client.getUserStatus('tourist', new AbortController().signal);

    const requests = fetcher.mock.calls.length;
    expect(requests).toBe(11);
    expect(gate.wait).toHaveBeenCalledTimes(requests);
    expect((requests - 1) * 2_000).toBeLessThan(CONTEST_LOAD_TIMEOUT_MS);
  });

  it('caps submission pages for bounded contest loads', async () => {
    const page = Array.from({ length: 5_000 }, (_, index) => submission(index + 1));
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockImplementation(async (input) => {
        const url = new URL(String(input));
        const from = Number(url.searchParams.get('from'));
        const count = Number(url.searchParams.get('count'));
        return okEnvelope(page.slice(0, count).map((item, index) => ({
          ...item,
          id: from - 1 + index + 1,
        })));
      });
    const client = new CodeforcesHttpClient({ fetcher, gate: noWaitGate });

    const result = await client.getUserStatus('tourist', new AbortController().signal, { maxPages: 2 });

    expect(result).toHaveLength(10_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('stops paginating on a short page', async () => {
    const items = Array.from({ length: 3 }, (_, index) => submission(index + 1));
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(okEnvelope(items));
    const client = new CodeforcesHttpClient({ fetcher, gate: noWaitGate });

    const result = await client.getUserStatus('tourist', new AbortController().signal);

    expect(result).toHaveLength(3);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('fetches and normalizes contest metadata', async () => {
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(okEnvelope([{
        id: 1900,
        name: 'Codeforces Round 900',
        durationSeconds: 7200,
        startTimeSeconds: 1_700_000_000,
        type: 'CF',
      }]));
    const client = new CodeforcesHttpClient({ fetcher, gate: noWaitGate });

    await expect(client.getContestList(new AbortController().signal)).resolves.toEqual([{
      contestId: 1900,
      startTimeSeconds: 1_700_000_000,
      durationSeconds: 7200,
    }]);
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('/contest.list');
  });

  it('fetches gym contests and keeps only ICPC contests', async () => {
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(okEnvelope([
        {
          id: 100,
          name: 'ICPC Gym 100',
          durationSeconds: 18000,
          startTimeSeconds: 1_700_000_000,
          phase: 'FINISHED',
          type: 'ICPC',
        },
        {
          id: 101,
          name: 'Non-ICPC Gym',
          durationSeconds: 7200,
          startTimeSeconds: 1_700_000_100,
          phase: 'FINISHED',
          type: 'IOI',
        },
        {
          id: 102,
          name: 'ICPC Gym without start',
          durationSeconds: 10800,
          startTimeSeconds: null,
          phase: null,
          type: 'ICPC',
        },
      ]));
    const client = new CodeforcesHttpClient({ fetcher, gate: noWaitGate });

    await expect(client.getIcpcContestList(new AbortController().signal)).resolves.toEqual([
      {
        contestId: 100,
        name: 'ICPC Gym 100',
        phase: 'FINISHED',
        startTimeSeconds: 1_700_000_000,
        durationSeconds: 18000,
        url: 'https://codeforces.com/gym/100',
      },
      {
        contestId: 102,
        name: 'ICPC Gym without start',
        phase: null,
        startTimeSeconds: null,
        durationSeconds: 10800,
        url: 'https://codeforces.com/gym/102',
      },
    ]);
    const url = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(url.pathname).toContain('/contest.list');
    expect(url.searchParams.get('gym')).toBe('true');
  });

  it('uses a fallback abort reason when signal.reason is missing', async () => {
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    const client = new CodeforcesHttpClient({ fetcher, gate: noWaitGate });
    const aborted = { aborted: true, reason: undefined } as unknown as AbortSignal;

    await expect(client.getUserStatus('tourist', aborted))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('caps history at 250,000 submissions and probes one overflow row', async () => {
    const page = Array.from({ length: 5_000 }, (_, index) => submission(index + 1));
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockImplementation(async (input) => {
        const url = new URL(String(input));
        const from = Number(url.searchParams.get('from'));
        const count = Number(url.searchParams.get('count'));
        if (from === 250_001) return okEnvelope([]);
        return okEnvelope(page.slice(0, count));
      });
    const client = new CodeforcesHttpClient({ fetcher, gate: noWaitGate });

    const result = await client.getUserStatus('tourist', new AbortController().signal);

    expect(result).toHaveLength(250_000);
    expect(fetcher).toHaveBeenCalledTimes(51);
    const lastUrl = new URL(String(fetcher.mock.calls.at(-1)?.[0]));
    expect(lastUrl.searchParams.get('from')).toBe('250001');
    expect(lastUrl.searchParams.get('count')).toBe('1');
  }, 30_000);
});

function submission(id: number) {
  return {
    id,
    creationTimeSeconds: 1_700_000_000,
    problem: { contestId: 1, index: 'A', tags: [] },
    verdict: 'OK',
  };
}
