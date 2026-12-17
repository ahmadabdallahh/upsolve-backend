import { z } from 'zod';
import { ADMIN_AUDIT_ACTIONS, USER_ROLES } from './rbac.types';

const limitSchema = z.coerce.number().int().min(1).max(50).default(20);
const cursorSchema = z.string().min(1).max(300).optional();

export const adminUserIdParamsSchema = z.strictObject({
  userId: z.string().uuid(),
});

export const adminRoleUpdateSchema = z.strictObject({
  role: z.enum(USER_ROLES),
});

export const adminUsersQuerySchema = z.strictObject({
  query: z.string().trim().min(1).max(100).optional(),
  role: z.enum(USER_ROLES).optional(),
  status: z.enum(['active', 'deactivated']).optional(),
  limit: limitSchema,
  cursor: cursorSchema,
});

export const adminCoachIdParamsSchema = z.strictObject({
  coachId: z.string().uuid(),
});

export const adminCoachStudentParamsSchema = z.strictObject({
  coachId: z.string().uuid(),
  studentId: z.string().uuid(),
});

export const adminCoachStudentsQuerySchema = z.strictObject({
  limit: limitSchema,
  cursor: cursorSchema,
});

export const adminAnalysesQuerySchema = z.strictObject({
  userId: z.string().uuid().optional(),
  status: z.enum(['pending', 'processing', 'completed', 'failed', 'cancelled']).optional(),
  limit: limitSchema,
  cursor: cursorSchema,
});

export const adminAnalysisParamsSchema = z.strictObject({
  analysisId: z.string().uuid(),
});

export const adminExportQuerySchema = z.strictObject({
  format: z.enum(['markdown', 'csv']).default('markdown'),
});

export const adminAuditEventsQuerySchema = z.strictObject({
  actorUserId: z.string().uuid().optional(),
  targetUserId: z.string().uuid().optional(),
  action: z.enum(ADMIN_AUDIT_ACTIONS).optional(),
  limit: limitSchema,
  cursor: cursorSchema,
});

export const coachStudentsQuerySchema = z.strictObject({
  limit: limitSchema,
  cursor: cursorSchema,
});

export const coachStudentParamsSchema = z.strictObject({
  studentId: z.string().uuid(),
});

export const coachAnalysisParamsSchema = z.strictObject({
  studentId: z.string().uuid(),
  analysisId: z.string().uuid(),
});

export const coachStudentAnalysesQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(256).optional(),
});

export const coachExportQuerySchema = z.strictObject({
  format: z.enum(['markdown', 'csv']).default('markdown'),
});
