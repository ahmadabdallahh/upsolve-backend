import { z } from 'zod';

const emailSchema = z.string().trim().email().max(254).transform((email) => email.toLowerCase());
const passwordSchema = z.string().superRefine((password, context) => {
  const bytes = Buffer.byteLength(password, 'utf8');
  if (bytes < 12 || bytes > 72) {
    context.addIssue({ code: 'custom', message: 'Password must be between 12 and 72 UTF-8 bytes.' });
  }
});
const currentPasswordSchema = z.string().min(1).superRefine((password, context) => {
  if (Buffer.byteLength(password, 'utf8') > 72) {
    context.addIssue({ code: 'custom', message: 'Password must not exceed 72 UTF-8 bytes.' });
  }
});

export const requestEmailChangeSchema = z.strictObject({
  email: emailSchema,
  password: currentPasswordSchema.optional(),
});

export const confirmEmailChangeSchema = z.strictObject({
  code: z.string().regex(/^\d{6}$/),
  password: currentPasswordSchema.optional(),
});

export const changePasswordSchema = z.strictObject({
  currentPassword: currentPasswordSchema.optional(),
  newPassword: passwordSchema,
});

export const deleteAccountSchema = z.strictObject({
  password: currentPasswordSchema.optional(),
}).optional();

export const unlinkGoogleSchema = z.strictObject({
  password: currentPasswordSchema,
});

export const twoFactorReauthSchema = z.strictObject({
  password: currentPasswordSchema.optional(),
}).optional();

export const twoFactorConfirmSchema = z.strictObject({
  code: z.string().regex(/^\d{6}$/),
});
