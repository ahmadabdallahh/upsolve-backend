import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import { AIProviderError } from '../../utils/application-error';
import type { GeminiBudget } from './gemini-budget';

// Per-account daily budget counts server-key Gemini section requests, not analyses:
// one full analysis uses 5 section requests, so the default allows ~10 analyses/day.
export const DEFAULT_PER_USER_DAILY_AI_BUDGET = 50;

export interface AiUsageSnapshot {
  day: string;
  /** Daily server-key Gemini section request limit (5 section requests per full analysis). */
  limit: number;
  /** Server-key Gemini section requests consumed today. */
  used: number;
  remaining: number;
  resetAt: string;
  appliesTo: 'server_gemini';
  byokBypassesQuota: true;
  byokEndpoint: '/api/v1/ai/keys/:provider';
}

export interface UserAiQuota {
  consume(userId: string): Promise<boolean>;
  refund?(userId: string): Promise<void>;
  getUsage(userId: string): Promise<AiUsageSnapshot>;
}

export function resolvePerUserDailyBudget(
  globalLimit: number,
  raw = process.env.GEMINI_PER_USER_DAILY_BUDGET,
): number {
  const parsed = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  const configured = Number.isInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_PER_USER_DAILY_AI_BUDGET;
  return Math.max(1, Math.min(globalLimit, configured));
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function nextUtcMidnight(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}

export class PostgresUserAiQuota implements UserAiQuota {
  constructor(
    private readonly pool: Pool,
    private readonly limit: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  consume(userId: string): Promise<boolean> {
    return withDatabaseError('ai_user_usage_consume', async () => {
      const day = utcDay(this.now());
      const result = await this.pool.query<{ requests: number }>(
        `INSERT INTO gemini_user_daily_usage (user_id, day, requests)
         VALUES ($1, $2, 1)
         ON CONFLICT (user_id, day) DO UPDATE
           SET requests = gemini_user_daily_usage.requests + 1, updated_at = now()
           WHERE gemini_user_daily_usage.requests < $3
         RETURNING requests`,
        [userId, day, this.limit],
      );
      return result.rows.length > 0;
    });
  }

  refund(userId: string): Promise<void> {
    return withDatabaseError('ai_user_usage_refund', async () => {
      const day = utcDay(this.now());
      await this.pool.query(
        `UPDATE gemini_user_daily_usage
         SET requests = GREATEST(requests - 1, 0), updated_at = now()
         WHERE user_id = $1 AND day = $2 AND requests > 0`,
        [userId, day],
      );
    });
  }

  getUsage(userId: string): Promise<AiUsageSnapshot> {
    return withDatabaseError('ai_user_usage_get', async () => {
      const now = this.now();
      const day = utcDay(now);
      const result = await this.pool.query<{ requests: number }>(
        `SELECT requests
         FROM gemini_user_daily_usage
         WHERE user_id = $1 AND day = $2`,
        [userId, day],
      );
      const used = result.rows[0]?.requests ?? 0;
      return {
        day,
        limit: this.limit,
        used,
        remaining: Math.max(0, this.limit - used),
        resetAt: nextUtcMidnight(now),
        appliesTo: 'server_gemini',
        byokBypassesQuota: true,
        byokEndpoint: '/api/v1/ai/keys/:provider',
      };
    });
  }
}

export function userScopedBudget(
  userId: string,
  globalBudget: GeminiBudget,
  quota: UserAiQuota,
): GeminiBudget {
  let outstanding = 0;

  async function refundGlobal(): Promise<void> {
    try {
      await globalBudget.refund?.();
    } catch {
      // Best effort: a failed refund must not mask the user-facing quota error.
    }
  }

  async function refundUser(): Promise<void> {
    try {
      await quota.refund?.(userId);
    } catch {
      // Best effort: a failed refund must not mask the user-facing quota error.
    }
  }

  return {
    async consume(): Promise<boolean> {
      // Reserve the shared global budget first so global exhaustion never burns user quota.
      const reserved = await globalBudget.consume();
      if (!reserved) return false;
      let userAllowed: boolean;
      try {
        userAllowed = await quota.consume(userId);
      } catch (error) {
        await refundGlobal();
        throw error;
      }
      if (!userAllowed) {
        await refundGlobal();
        const usage = await quota.getUsage(userId);
        throw new AIProviderError('AI_USER_BUDGET_EXCEEDED', 429, false, {
          limit: usage.limit,
          used: usage.used,
          remaining: usage.remaining,
          resetAt: usage.resetAt,
          byokEndpoint: usage.byokEndpoint,
        });
      }
      outstanding += 1;
      return true;
    },
    async refund(): Promise<void> {
      // Guard against duplicate refunds after a provider failure or fallback.
      if (outstanding <= 0) return;
      outstanding -= 1;
      await Promise.all([refundGlobal(), refundUser()]);
    },
  };
}
