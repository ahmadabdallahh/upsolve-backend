import { z } from 'zod';
import { decodeBoundCursor, encodeBoundCursor } from '../../utils/json-cursor';

const hashSchema = z.string().min(1);

const idCursorSchema = z.strictObject({
  createdAt: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
  f: hashSchema,
});

export interface IdCursor {
  createdAt: string;
  id: string;
}

export function encodeIdCursor(cursor: IdCursor, filters: unknown = null): string {
  return encodeBoundCursor({ createdAt: cursor.createdAt, id: cursor.id }, filters);
}

export function decodeIdCursor(cursor: string, message: string, filters: unknown = null): IdCursor {
  return decodeBoundCursor<IdCursor>(cursor, idCursorSchema, message, (value) => ({
    createdAt: value.createdAt,
    id: value.id,
  }), filters);
}

const studentCursorSchema = z.strictObject({
  createdAt: z.string().datetime({ offset: true }),
  studentId: z.string().uuid(),
  f: hashSchema,
});

export interface StudentCursor {
  createdAt: string;
  studentId: string;
}

export type StudentUsernameCursor = StudentCursor;

export function encodeStudentCursor(cursor: StudentCursor, filters: unknown = null): string {
  return encodeBoundCursor({ createdAt: cursor.createdAt, studentId: cursor.studentId }, filters);
}

export function decodeStudentCursor(
  cursor: string,
  message: string,
  filters: unknown = null,
): StudentCursor {
  return decodeBoundCursor<StudentCursor>(cursor, studentCursorSchema, message, (value) => ({
    createdAt: value.createdAt,
    studentId: value.studentId,
  }), filters);
}

export function encodeUsernameCursor(
  cursor: StudentCursor | { username: string; studentId: string; createdAt?: string },
  filters: unknown = null,
): string {
  return encodeStudentCursor({
    createdAt: cursor.createdAt ?? '1970-01-01T00:00:00.000Z',
    studentId: cursor.studentId,
  }, filters);
}

export function decodeUsernameCursor(cursor: string, message: string, filters: unknown = null): StudentCursor {
  return decodeStudentCursor(cursor, message, filters);
}
