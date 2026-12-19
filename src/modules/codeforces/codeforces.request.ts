import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { CodeforcesError } from '../../utils/application-error';
import { IntervalRequestGate } from './request-gate';
import type { CodeforcesRequestGate } from './request-gate';
import { readBoundedText } from './response-reader';
import { getTraceHeaders } from '../../utils/tracing';

const API_BASE_URL = 'https://codeforces.com/api/';
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_RETRIES = 2;
const TIMEOUT_MS = 10_000;

const envelopeSchema = z.object({
  status: z.string(),
  result: z.unknown().optional(),
  comment: z.string().optional(),
}).passthrough();

export interface CodeforcesApiRequestOptions {
  fetcher?: typeof fetch;
  gate?: CodeforcesRequestGate;
  timeoutMs?: number;
  wait?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
}

export class CodeforcesApiRequester {
  private readonly fetcher: typeof fetch;
  private readonly gate: CodeforcesRequestGate;
  private readonly timeoutMs: number;
  private readonly wait: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  private readonly random: () => number;

  constructor(options: CodeforcesApiRequestOptions = {}) {
    this.fetcher = options.fetcher ?? fetch;
    this.gate = options.gate ?? new IntervalRequestGate();
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.wait = options.wait ?? defaultWait;
    this.random = options.random ?? Math.random;
  }

  async getResult<T>(
    method: string,
    params: Record<string, string | number>,
    schema: z.ZodType<T>,
    signal: AbortSignal,
  ): Promise<T> {
    const payload = await this.requestJson(method, params, signal);
    const envelope = envelopeSchema.safeParse(payload);
    if (!envelope.success) throw new CodeforcesError('CODEFORCES_INVALID_RESPONSE');
    if (envelope.data.status !== 'OK') {
      const missingProfile = method === 'user.info' && /not found/i.test(envelope.data.comment ?? '');
      throw missingProfile
        ? new CodeforcesError('CODEFORCES_PROFILE_NOT_FOUND', 404)
        : new CodeforcesError('CODEFORCES_UNAVAILABLE');
    }

    const result = schema.safeParse(envelope.data.result);
    if (!result.success) throw new CodeforcesError('CODEFORCES_INVALID_RESPONSE');
    return result.data;
  }

  private async requestJson(
    method: string,
    params: Record<string, string | number>,
    signal: AbortSignal,
  ): Promise<unknown> {
    const url = new URL(method, API_BASE_URL);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, String(value));
    }

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      await this.gate.wait(signal);
      try {
        const response = await this.fetcher(url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]),
          redirect: 'error',
          headers: {
            Accept: 'application/json',
            'User-Agent': 'codeforces-ai-analyzer/0.1.0',
            ...getTraceHeaders(),
          },
        });
        if (await this.retryableResponse(response, attempt, signal)) continue;
        if (!response.ok) {
          if (method.startsWith('user.') && response.status === 400
            && await isMissingProfileResponse(response)) {
            throw new CodeforcesError('CODEFORCES_PROFILE_NOT_FOUND', 404);
          }
          throw new CodeforcesError('CODEFORCES_HTTP_ERROR');
        }
        return this.parseJson(await readBoundedText(response, MAX_RESPONSE_BYTES));
      } catch (error) {
        if (signal.aborted || error instanceof CodeforcesError) throw error;
        if (attempt === MAX_RETRIES) throw new CodeforcesError();
        await this.wait(this.retryDelay(attempt), signal);
      }
    }

    throw new CodeforcesError();
  }

  private async retryableResponse(response: Response, attempt: number, signal: AbortSignal): Promise<boolean> {
    if (response.status !== 429 && response.status < 500) return false;
    await response.body?.cancel();
    if (attempt === MAX_RETRIES) throw new CodeforcesError();
    const retryAfter = Number(response.headers.get('retry-after')) * 1000;
    await this.wait(Math.max(this.retryDelay(attempt), boundedRetryAfter(retryAfter)), signal);
    return true;
  }

  private retryDelay(attempt: number): number {
    return Math.min(2_000, 500 * (2 ** attempt) + Math.floor(this.random() * 250));
  }

  private parseJson(text: string): unknown {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new CodeforcesError('CODEFORCES_INVALID_RESPONSE');
    }
  }
}

async function isMissingProfileResponse(response: Response): Promise<boolean> {
  try {
    const payload = envelopeSchema.safeParse(
      JSON.parse(await readBoundedText(response, MAX_RESPONSE_BYTES)) as unknown,
    );
    return payload.success
      && payload.data.status !== 'OK'
      && /not found/i.test(payload.data.comment ?? '');
  } catch {
    return false;
  }
}

function boundedRetryAfter(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.min(value, 10_000) : 0;
}

function defaultWait(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return sleep(milliseconds, undefined, { signal }).then(() => undefined);
}
