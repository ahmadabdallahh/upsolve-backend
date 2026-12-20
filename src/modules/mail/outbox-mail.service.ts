import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { env } from '../../config/env';
import { withDatabaseError } from '../../database/with-database-error';
import { MessageMailDelivery } from './mail.delivery';
import type { MailMessage, MailTransport } from './mail.types';

export const OUTBOX_MAX_ATTEMPTS = 5;
const OUTBOX_BATCH_SIZE = 20;
const OUTBOX_CLAIM_TIMEOUT = '10 minutes';
let processing = false;

export class OutboxMailService extends MessageMailDelivery {
  constructor(
    private readonly pool: Pool,
    frontendUrl: string = env.FRONTEND_URL,
  ) {
    super(frontendUrl);
  }

  protected deliver(message: MailMessage): Promise<void> {
    return withDatabaseError('mail_outbox_enqueue', async () => {
      await this.pool.query(
        `INSERT INTO mail_outbox (recipient, subject, body, headers)
         VALUES ($1, $2, $3, $4::jsonb)`,
        [
          message.to,
          message.subject,
          message.text,
          message.headers ? JSON.stringify(message.headers) : null,
        ],
      );
    });
  }
}

export function outboxBackoffSeconds(attempts: number): number {
  return Math.min(3_600, 60 * 2 ** Math.max(0, attempts - 1));
}

interface OutboxRow {
  id: string;
  recipient: string;
  subject: string;
  body: string;
  headers: Record<string, string> | null;
  attempts: number;
}

export async function processMailOutbox(
  pool: Pool,
  transport: MailTransport,
  from: string,
  now: () => Date = () => new Date(),
): Promise<number> {
  // Why: single-instance scheduler guard prevents overlapping runs double-sending rows.
  if (processing) return 0;
  processing = true;
  try {
    const claimToken = randomUUID();
    const result = await pool.query<OutboxRow>(
      `UPDATE mail_outbox
       SET claimed_at = now(), claim_token = $3::uuid
       WHERE id IN (
         SELECT id
         FROM mail_outbox
         WHERE status = 'pending'
           AND next_attempt_at <= $1
           AND (
             claimed_at IS NULL
             OR claimed_at < now() - interval '${OUTBOX_CLAIM_TIMEOUT}'
           )
         ORDER BY next_attempt_at, created_at
         LIMIT $2
         FOR UPDATE SKIP LOCKED
       )
       RETURNING id, recipient, subject, body, headers, attempts`,
      [now(), OUTBOX_BATCH_SIZE, claimToken],
    );
    for (const row of result.rows) await deliverRow(pool, transport, from, row, claimToken, now);
    return result.rows.length;
  } finally {
    processing = false;
  }
}

async function deliverRow(
  pool: Pool,
  transport: MailTransport,
  from: string,
  row: OutboxRow,
  claimToken: string,
  now: () => Date,
): Promise<void> {
  try {
    await transport.sendMail({
      from,
      to: row.recipient,
      subject: row.subject,
      text: row.body,
      ...(row.headers ? { headers: row.headers } : {}),
    });
    await pool.query(
      `UPDATE mail_outbox
       SET status = 'sent', sent_at = $2, attempts = attempts + 1,
           last_error = NULL, claimed_at = NULL, claim_token = NULL, body = '', headers = NULL
       WHERE id = $1 AND claim_token = $3::uuid AND status = 'pending'`,
      [row.id, now(), claimToken],
    );
  } catch (error) {
    const attempts = row.attempts + 1;
    const status = attempts >= OUTBOX_MAX_ATTEMPTS ? 'failed' : 'pending';
    const nextAttempt = new Date(now().getTime() + outboxBackoffSeconds(attempts) * 1_000);
    await pool.query(
      `UPDATE mail_outbox
       SET status = $2, attempts = $3, next_attempt_at = $4, last_error = $5,
           claimed_at = NULL, claim_token = NULL,
           body = CASE WHEN $2 = 'failed' THEN '' ELSE body END,
           headers = CASE WHEN $2 = 'failed' THEN NULL ELSE headers END
       WHERE id = $1 AND claim_token = $6::uuid AND status = 'pending'`,
      [row.id, status, attempts, nextAttempt, error instanceof Error ? error.name : 'UnknownError', claimToken],
    );
  }
}
