import 'dotenv/config';
import { z } from 'zod';

const originSchema = z.string().url().refine((value) => {
    const url = new URL(value);
    return url.origin === value && ['http:', 'https:'].includes(url.protocol);
}, 'Must be an HTTP(S) origin without a path');

const originListSchema = z.preprocess((value) => {
    if (typeof value !== 'string') return value;
    const origins = value.split(',').map((origin) => origin.trim()).filter(Boolean);
    return origins.length > 0 ? origins : undefined;
}, z.array(originSchema).optional());

const googleRedirectSchema = z.string().url().refine((value) => {
    const url = new URL(value);
    return url.pathname === '/api/v1/auth/google/callback' && !url.search && !url.hash;
}, 'Must be the Google OAuth callback URL');

const envSchema = z.object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(8000),
    DATABASE_URL: z.string().url().refine(
        (value) => ['postgres:', 'postgresql:'].includes(new URL(value).protocol),
        'Must be a PostgreSQL connection URL',
    ),
    SESSION_SECRET: z.string().min(32),
    TOKEN_HMAC_SECRET: z.string().min(32),
    BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),
    FRONTEND_URL: originSchema,
    CORS_ORIGINS: originListSchema,
    SESSION_COOKIE_SAME_SITE: z.enum(['lax', 'none']).default('lax'),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    SMTP_HOST: z.string().min(1),
    SMTP_PORT: z.coerce.number().int().min(1).max(65_535),
    SMTP_USER: z.string().min(1),
    SMTP_PASS: z.string().min(1),
    SMTP_FROM: z.string().min(1),
    GOOGLE_GENAI_API_KEY: z.string().min(1),
    GOOGLE_GENAI_MODEL: z.string().min(1),
    GOOGLE_OAUTH_CLIENT_ID: z.string().min(1),
    GOOGLE_OAUTH_CLIENT_SECRET: z.string().min(1),
    GOOGLE_OAUTH_REDIRECT_URL: googleRedirectSchema,
    INITIAL_ADMIN_EMAIL: z.preprocess(
        (value) => {
            if (typeof value !== 'string') return value;
            const email = value.trim().toLowerCase();
            return email === '' ? undefined : email;
        },
        z.string().email().max(254).optional(),
    ),
    GEMINI_DAILY_REQUEST_BUDGET: z.coerce.number().int().positive().default(1_000),
    BYOK_ENCRYPTION_KEY: z.string().refine(
        (value) => Buffer.from(value, 'base64').length === 32,
        'Must be a base64-encoded 32-byte key',
    ),
    UPLOAD_DIR: z.string().trim().min(1).default('uploads'),
    REDIS_URL: z.preprocess(
        (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
        z.string().url().refine(
            (value) => ['redis:', 'rediss:'].includes(new URL(value).protocol),
            'Must be a Redis connection URL',
        ).optional(),
    ),
}).superRefine((config, context) => {
    if (config.SESSION_SECRET === config.TOKEN_HMAC_SECRET) {
        context.addIssue({
            code: 'custom',
            path: ['TOKEN_HMAC_SECRET'],
            message: 'Must differ from SESSION_SECRET',
        });
    }

    if (config.SESSION_COOKIE_SAME_SITE === 'none' && config.NODE_ENV !== 'production') {
        context.addIssue({
            code: 'custom',
            path: ['SESSION_COOKIE_SAME_SITE'],
            message: 'SameSite=None requires production HTTPS',
        });
    }

    if (config.NODE_ENV === 'production' && new URL(config.FRONTEND_URL).protocol !== 'https:') {
        context.addIssue({
            code: 'custom',
            path: ['FRONTEND_URL'],
            message: 'Production frontend origin must use HTTPS',
        });
    }

    const insecureCorsOrigin = (config.CORS_ORIGINS ?? []).some((origin) => {
        const url = new URL(origin);
        const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
        return url.protocol !== 'https:' && !isLocal;
    });
    if (config.NODE_ENV === 'production' && insecureCorsOrigin) {
        context.addIssue({
            code: 'custom',
            path: ['CORS_ORIGINS'],
            message: 'Production CORS origins must use HTTPS (except localhost)',
        });
    }

    if (config.NODE_ENV === 'production' && new URL(config.GOOGLE_OAUTH_REDIRECT_URL).protocol !== 'https:') {
        context.addIssue({
            code: 'custom',
            path: ['GOOGLE_OAUTH_REDIRECT_URL'],
            message: 'Production OAuth callback must use HTTPS',
        });
    }
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
    const invalidVariables = [...new Set(
        parsed.error.issues.map((issue) => String(issue.path[0] ?? 'environment')),
    )];
    throw new Error(`Invalid environment configuration: ${invalidVariables.join(', ')}`);
}

export const env = parsed.data;
export type Environment = typeof env;
