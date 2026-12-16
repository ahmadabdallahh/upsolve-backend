import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import {
  analysisCompletedMessage,
  analysisFailedMessage,
  emailChangeVerificationMessage,
  emailChangedMessage,
  passwordResetMessage,
  verificationMessage,
} from './mail.messages';
import type { MailDelivery, MailMessage, MailTransport } from './mail.types';

export const OUTBOX_MAX_ATTEMPTS = 5;
const OUTBOX_BATCH_SIZE = 20;

export class OutboxMailService implements MailDelivery {
  constructor(private readonly pool: Pool) {}

  sendVerification(email: string, code: string): Promise<void> {
    return this.enqueue(verificationMessage(email, code));
  }

  sendPasswordReset(email: string, token: string): Promise<void> {
    return this.enqueue(passwordResetMessage(email, token));
  }

  sendEmailChangeVerification(email: string, code: string): Promise<void> {
    return this.enqueue(emailChangeVerificationMessage(email, code));
  }

  sendEmailChanged(oldEmail: string, newEmail: string): Promise<void> {
    return this.enqueue(emailChangedMessage(oldEmail, newEmail));
  }

  sendAnalysisCompleted(email: string, analysisId: string): Promise<void> {
    return this.enqueue(analysisCompletedMessage(email, analysisId));
  }

  sendAnalysisFailed(email: string, analysisId: string, errorCode: string): Promise<void> {
    return this.enqueue(analysisFailedMessage(email, analysisId, errorCode));
  }

  private enqueue(message: MailMessage): Promise<void> {
    return withDatabaseError('mail_outbox_enqueue', async () => {
      await this.pool.query(
        `INSERT INTO mail_outbox (recipient, subject, body)
         VALUES ($1, $2, $3)`,
        [message.to, message.subject, message.text],
      );
    });
  }
}

export function outboxBackoffSeconds(attempts: number): number {
  return Math.min(3_600, 60 * 2 ** Math.max(0, attempts - 1));
}

export async function processMailOutbox(
  pool: Pool,
  transport: MailTransport,
  from: string,
  now: () => Date = () => new Date(),
): Promise<number> {
  const result = await pool.query<{ id: string; recipient: string; subject: string; body: string; attempts: number }>(
    `SELECT id, recipient, subject, body, attempts
     FROM mail_outbox
     WHERE status = 'pending' AND next_attempt_at <= $1
     ORDER BY next_attempt_at ASC
     LIMIT $2`,
    [now(), OUTBOX_BATCH_SIZE],
  );
  let processed = 0;
  for (const row of result.rows) {
    processed += 1;
    try {
      await transport.sendMail({ from, to: row.recipient, subject: row.subject, text: row.body });
      await pool.query(
        `UPDATE mail_outbox
         SET status = 'sent', sent_at = $2, attempts = attempts + 1, last_error = NULL
         WHERE id = $1`,
        [row.id, now()],
      );
    } catch (error) {
      const attempts = row.attempts + 1;
      const status = attempts >= OUTBOX_MAX_ATTEMPTS ? 'failed' : 'pending';
      const nextAttempt = new Date(now().getTime() + outboxBackoffSeconds(attempts) * 1_000);
      await pool.query(
        `UPDATE mail_outbox
         SET status = $2, attempts = $3, next_attempt_at = $4, last_error = $5
         WHERE id = $1`,
        [row.id, status, attempts, nextAttempt, error instanceof Error ? error.name : 'UnknownError'],
      );
    }
  }
  return processed;
}
