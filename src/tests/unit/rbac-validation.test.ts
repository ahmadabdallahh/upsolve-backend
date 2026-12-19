import {
  adminAnalysesQuerySchema,
  adminAuditEventsQuerySchema,
  adminRoleUpdateSchema,
  adminUsersQuerySchema,
  coachAnalysisParamsSchema,
} from '../../modules/rbac/rbac.validation';
import {
  decodeIdCursor,
  decodeUsernameCursor,
  encodeIdCursor,
  encodeUsernameCursor,
} from '../../modules/rbac/rbac.cursor';
import { HttpError } from '../../utils/application-error';

const id = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';

describe('RBAC validation', () => {
  it('applies strict defaults and enum filters for admin lists', () => {
    expect(adminUsersQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(adminUsersQuerySchema.parse({
      query: '  Coder  ',
      role: 'coach',
      status: 'deactivated',
      limit: '5',
    })).toEqual({
      query: 'Coder',
      role: 'coach',
      status: 'deactivated',
      limit: 5,
    });
    expect(adminUsersQuerySchema.safeParse({ limit: '51' }).success).toBe(false);
    expect(adminUsersQuerySchema.safeParse({ unknown: true }).success).toBe(false);

    expect(adminAnalysesQuerySchema.parse({ userId: id, status: 'completed' })).toEqual({
      userId: id,
      status: 'completed',
      limit: 20,
    });
    expect(adminAuditEventsQuerySchema.parse({ action: 'role_changed' })).toEqual({
      action: 'role_changed',
      limit: 20,
    });
    expect(adminAuditEventsQuerySchema.safeParse({ action: 'unknown' }).success).toBe(false);
  });

  it('validates role updates and coach analysis params strictly', () => {
    expect(adminRoleUpdateSchema.parse({ role: 'admin' })).toEqual({ role: 'admin' });
    expect(adminRoleUpdateSchema.safeParse({ role: 'admin', extra: true }).success).toBe(false);
    expect(adminRoleUpdateSchema.safeParse({ role: 'owner' }).success).toBe(false);
    expect(coachAnalysisParamsSchema.parse({ studentId: id, analysisId: id })).toEqual({
      studentId: id,
      analysisId: id,
    });
  });

  it('round-trips canonical cursors and rejects malformed ones', () => {
    const idCursor = { createdAt: '2026-01-03T10:15:00.000Z', id };
    const encodedId = encodeIdCursor(idCursor);
    expect(decodeIdCursor(encodedId, 'bad cursor')).toEqual(idCursor);

    const usernameCursor = { createdAt: '2026-01-03T10:15:00.000Z', studentId: id };
    const encodedUsername = encodeUsernameCursor(usernameCursor);
    expect(decodeUsernameCursor(encodedUsername, 'bad cursor')).toEqual(usernameCursor);

    expect(() => decodeIdCursor('bad-cursor', 'bad cursor')).toThrow(HttpError);
    expect(() => decodeIdCursor('bad-cursor', 'bad cursor')).toThrow('bad cursor');
    expect(() => decodeUsernameCursor(
      Buffer.from(JSON.stringify({ username: 'UPPER', studentId: id })).toString('base64url'),
      'bad cursor',
    )).toThrow(HttpError);
    expect(() => decodeIdCursor(encodedId, 'bad cursor', { role: 'admin' })).toThrow(HttpError);

    const whitespaceId = Buffer.from(JSON.stringify(idCursor, null, 2)).toString('base64url');
    expect(() => decodeIdCursor(whitespaceId, 'bad cursor')).toThrow(HttpError);
    const reorderedId = Buffer.from(JSON.stringify({ id, createdAt: idCursor.createdAt }))
      .toString('base64url');
    expect(() => decodeIdCursor(reorderedId, 'bad cursor')).toThrow(HttpError);

    const whitespaceUsername = Buffer.from(JSON.stringify(usernameCursor, null, 2))
      .toString('base64url');
    expect(() => decodeUsernameCursor(whitespaceUsername, 'bad cursor')).toThrow(HttpError);
    const reorderedUsername = Buffer.from(JSON.stringify({
      studentId: id,
      createdAt: usernameCursor.createdAt,
    })).toString('base64url');
    expect(() => decodeUsernameCursor(reorderedUsername, 'bad cursor')).toThrow(HttpError);
  });
});
