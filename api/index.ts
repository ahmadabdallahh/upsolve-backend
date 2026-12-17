import type { IncomingMessage, ServerResponse } from 'node:http';
import { waitUntil } from '@vercel/functions';
import { createRuntimeApp } from '../src/server';
import { pool } from '../src/config/database';
import { mailer, mailFrom } from '../src/config/mailer';
import { processMailOutbox } from '../src/modules/mail/outbox-mail.service';
import { logger } from '../src/utils/logger';

const app = createRuntimeApp();

function processOutbox(): void {
  try {
    waitUntil(processMailOutbox(pool, mailer, mailFrom).catch((error: unknown) => {
      logger.error('mail_outbox.process_failed', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }));
  } catch {
    // waitUntil is unavailable when invoked outside the Vercel runtime.
  }
}

export default function handler(request: IncomingMessage, response: ServerResponse) {
  processOutbox();
  response.once('finish', processOutbox);
  return app(request as never, response as never);
}
