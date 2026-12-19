import { z } from 'zod';
import {
  AI_MODEL_CAPABILITIES,
  AI_MODEL_TIERS,
  AI_PROVIDER_IDS,
} from './model-catalog';

export const aiProviderParamsSchema = z.strictObject({
  provider: z.enum(AI_PROVIDER_IDS),
});

export const customAiModelSchema = z.strictObject({
  id: z.string().trim().min(1).max(128),
  label: z.string().trim().min(1).max(128).optional(),
  tier: z.enum(AI_MODEL_TIERS).optional(),
  capabilities: z.array(z.enum(AI_MODEL_CAPABILITIES)).max(AI_MODEL_CAPABILITIES.length).optional(),
});

const currentPasswordSchema = z.string().min(1).superRefine((password, context) => {
  if (Buffer.byteLength(password, 'utf8') > 72) {
    context.addIssue({ code: 'custom', message: 'Password must not exceed 72 UTF-8 bytes.' });
  }
});

export const aiReauthSchema = z.strictObject({
  password: currentPasswordSchema.optional(),
  currentPassword: currentPasswordSchema.optional(),
});

export const saveAiKeySchema = z.strictObject({
  apiKey: z.string().trim().min(4).max(512),
  baseUrl: z.string().trim().min(1).max(500).optional(),
  customName: z.string().trim().min(1).max(80).optional(),
  customModels: z.array(customAiModelSchema).max(50).optional(),
  password: currentPasswordSchema.optional(),
  currentPassword: currentPasswordSchema.optional(),
});

export const aiPreferenceSchema = z.strictObject({
  provider: z.enum(AI_PROVIDER_IDS),
  model: z.string().trim().min(1).max(128),
  password: currentPasswordSchema.optional(),
  currentPassword: currentPasswordSchema.optional(),
});

export type SaveAiKeyInput = z.infer<typeof saveAiKeySchema>;
