import { z } from 'zod';
import { HttpError } from '../../utils/application-error';

const idCursorSchema = z.strictObject({
  createdAt: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
});

export interface IdCursor {
  createdAt: string;
  id: string;
}

export function encodeIdCursor(cursor: IdCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

export function decodeIdCursor(cursor: string, message: string): IdCursor {
  try {
    const json = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = idCursorSchema.safeParse(JSON.parse(json));
    if (!parsed.success || Buffer.from(json).toString('base64url') !== cursor) {
      throw new Error('Invalid cursor.');
    }
    return parsed.data;
  } catch {
    throw new HttpError(422, 'VALIDATION_ERROR', message);
  }
}

const usernameCursorSchema = z.strictObject({
  username: z.string().regex(/^[a-z0-9_]{3,32}$/),
  studentId: z.string().uuid(),
});

export interface UsernameCursor {
  username: string;
  studentId: string;
}

export function encodeUsernameCursor(cursor: UsernameCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

export function decodeUsernameCursor(cursor: string, message: string): UsernameCursor {
  try {
    const json = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = usernameCursorSchema.safeParse(JSON.parse(json));
    if (!parsed.success || Buffer.from(json).toString('base64url') !== cursor) {
      throw new Error('Invalid cursor.');
    }
    return parsed.data;
  } catch {
    throw new HttpError(422, 'VALIDATION_ERROR', message);
  }
}
