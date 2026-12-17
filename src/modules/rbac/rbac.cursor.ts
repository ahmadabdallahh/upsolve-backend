import { z } from 'zod';
import { decodeJsonCursor, encodeJsonCursor } from '../../utils/json-cursor';

const idCursorSchema = z.strictObject({
  createdAt: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
});

export interface IdCursor {
  createdAt: string;
  id: string;
}

export function encodeIdCursor(cursor: IdCursor): string {
  return encodeJsonCursor({ createdAt: cursor.createdAt, id: cursor.id });
}

export function decodeIdCursor(cursor: string, message: string): IdCursor {
  return decodeJsonCursor(cursor, idCursorSchema, message, (value) => ({
    createdAt: value.createdAt,
    id: value.id,
  }));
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
  return encodeJsonCursor({ username: cursor.username, studentId: cursor.studentId });
}

export function decodeUsernameCursor(cursor: string, message: string): UsernameCursor {
  return decodeJsonCursor(cursor, usernameCursorSchema, message, (value) => ({
    username: value.username,
    studentId: value.studentId,
  }));
}
