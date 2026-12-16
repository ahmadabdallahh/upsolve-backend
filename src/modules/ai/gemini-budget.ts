import type { Pool } from 'pg';

export interface GeminiBudget {
  consume(): Promise<boolean>;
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
}

export class PostgresGeminiBudget implements GeminiBudget {
  constructor(
    private readonly pool: Pool,
    private readonly limit: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async consume(): Promise<boolean> {
    const day = this.now().toISOString().slice(0, 10);
    const result = await this.pool.query<{ requests: number }>(
      `INSERT INTO gemini_daily_usage (day, requests)
       VALUES ($1, 1)
       ON CONFLICT (day) DO UPDATE SET requests = gemini_daily_usage.requests + 1, updated_at = now()
       RETURNING requests`,
      [day],
    );
    return (result.rows[0]?.requests ?? 0) <= this.limit;
  }
}
