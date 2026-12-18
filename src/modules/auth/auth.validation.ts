import { z } from 'zod';
import { usernameSchema } from '../../utils/username.schema';

const emailSchema = z.string().trim().email().max(254).transform((email) => email.toLowerCase());
const passwordSchema = z.string().superRefine((password, context) => {
  const bytes = Buffer.byteLength(password, 'utf8');
  if (bytes < 12 || bytes > 72) {
    context.addIssue({
      code: 'custom',
      message: 'Password must be between 12 and 72 UTF-8 bytes.',
    });
  }
});

const loginPasswordSchema = z.string().min(1).superRefine((password, context) => {
  if (Buffer.byteLength(password, 'utf8') > 72) {
    context.addIssue({
      code: 'custom',
      message: 'Password must not exceed 72 UTF-8 bytes.',
    });
  }
});

export const signupSchema = z.strictObject({
  username: usernameSchema,
  email: emailSchema,
  password: passwordSchema,
});

export const emailVerificationSchema = z.strictObject({
  email: emailSchema,
  code: z.string().regex(/^\d{6}$/),
});

export const emailSchemaBody = z.strictObject({ email: emailSchema });

export const loginSchema = z.strictObject({
  identifier: z.string().trim().min(1).max(254).transform((identifier) => identifier.toLowerCase()),
  password: loginPasswordSchema,
});

export const twoFactorLoginSchema = z.strictObject({
  email: emailSchema,
  code: z.string().regex(/^\d{6}$/),
  challengeToken: z.string().min(1).max(2048),
});

export const twoFactorResendSchema = z.strictObject({
  email: emailSchema,
  challengeToken: z.string().max(2048).optional(),
});

export const forgotPasswordSchema = emailSchemaBody;

export const reactivateSchema = z.strictObject({
  email: emailSchema,
  password: loginPasswordSchema,
});

export const resetPasswordSchema = z.strictObject({
  email: emailSchema,
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  newPassword: passwordSchema,
});

export const googleCallbackQuerySchema = z.object({
  state: z.string().min(1).max(128),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().min(1).max(128).optional(),
}).refine(
  ({ code, error }) => Boolean(code) !== Boolean(error),
  'Expected exactly one OAuth code or error.',
);

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type EmailVerificationInput = z.infer<typeof emailVerificationSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type ReactivateInput = z.infer<typeof reactivateSchema>;
