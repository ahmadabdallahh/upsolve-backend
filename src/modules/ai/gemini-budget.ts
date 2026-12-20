import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';

export interface GeminiBudget {
  consume(): Promise<boolean>;
  refund?(): Promise<void>;
}

export class InMemoryGeminiBudget implements GeminiBudget {
  private day = '';
  private used = 0;

  constructor(
    private readonly limit: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async consume(): Promise<boolean> {
    const currentDay = this.now().toISOString().slice(0, 10);
    if (currentDay !== this.day) {
      this.day = currentDay;
      this.used = 0;
    }
    if (this.used >= this.limit) return false;
    this.used += 1;
    return true;
  }

  async refund(): Promise<void> {
    const currentDay = this.now().toISOString().slice(0, 10);
    if (currentDay !== this.day) return;
    this.used = Math.max(0, this.used - 1);
  }
}

export class PostgresGeminiBudget implements GeminiBudget {
  constructor(
    private readonly pool: Pool,
    private readonly limit: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  consume(): Promise<boolean> {
    return withDatabaseError('gemini_budget_consume', async () => {
      const day = this.now().toISOString().slice(0, 10);
      const result = await this.pool.query<{ requests: number }>(
        `INSERT INTO gemini_daily_usage (day, requests)
         VALUES ($1, 1)
         ON CONFLICT (day) DO UPDATE
           SET requests = gemini_daily_usage.requests + 1, updated_at = now()
           WHERE gemini_daily_usage.requests < $2
         RETURNING requests`,
        [day, this.limit],
      );
      return result.rows.length > 0;
    });
  }

  refund(): Promise<void> {
    return withDatabaseError('gemini_budget_refund', async () => {
      const day = this.now().toISOString().slice(0, 10);
      await this.pool.query(
        `UPDATE gemini_daily_usage
         SET requests = GREATEST(requests - 1, 0), updated_at = now()
         WHERE day = $1 AND requests > 0`,
        [day],
      );
    });
  }
}
