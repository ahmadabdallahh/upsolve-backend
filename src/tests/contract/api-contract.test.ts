import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import { analysisReportV1Schema } from '../../modules/analysis/engine/schemas/analysis-report.schema';
import { buildDeterministicSections } from '../../modules/analysis/analysis.section-runner';

const root = resolve(__dirname, '../../..');
const openapi = JSON.parse(readFileSync(join(root, 'docs/openapi.json'), 'utf8')) as {
    paths: Record<string, Record<string, unknown>>;
    components: {
        schemas: Record<string, { required?: string[]; enum?: string[] }>;
    };
};

const httpMethods = new Set(['get', 'post', 'put', 'patch', 'delete']);

function normalizePath(path: string): string {
    return path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

function listRouteFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const fullPath = join(directory, entry.name);
        if (entry.isDirectory()) return listRouteFiles(fullPath);
        return entry.isFile() && entry.name.endsWith('.routes.ts') ? [fullPath] : [];
    });
}

function extractRoutes(source: string, prefix: string): string[] {
    const routes: string[] = [];
    const pattern = /router\s*\.\s*(get|post|put|patch|delete)\(\s*'([^']+)'/g;
    for (const match of source.matchAll(pattern)) {
        const method = match[1];
        const path = match[2];
        if (!method || !path) continue;
        const fullPath = path === '/' ? prefix : `${prefix}${path}`;
        routes.push(`${method.toUpperCase()} ${normalizePath(fullPath)}`);
    }
    return routes;
}

function routesFromFile(file: string): string[] {
    const source = readFileSync(file, 'utf8');
    const name = basename(file);
    if (name === 'analysis.routes.ts') {
        const sharedStart = source.indexOf('export function createSharedAnalysisRouter');
        return [
            ...extractRoutes(source.slice(0, sharedStart), '/api/v1/analyses'),
            ...extractRoutes(source.slice(sharedStart), '/api/v1/shared'),
        ];
    }
    const prefixes: Record<string, string> = {
        'auth.routes.ts': '/api/v1/auth',
        'users.routes.ts': '/api/v1/users',
        'preferences.routes.ts': '/api/v1/preferences',
        'avatar.routes.ts': '/api/v1/avatars',
        'ai-settings.routes.ts': '/api/v1/ai',
        'ai-usage.routes.ts': '/api/v1/ai',
        'contests.routes.ts': '/api/v1/contests',
        'training.routes.ts': '/api/v1/training',
        'admin.routes.ts': '/api/v1/admin',
        'coach.routes.ts': '/api/v1/coach',
    };
    const prefix = prefixes[name];
    if (!prefix) throw new Error(`Unmapped route file: ${name}`);
    return extractRoutes(source, prefix);
}

function staticAppRoutes(): string[] {
    const source = readFileSync(join(root, 'src/app.ts'), 'utf8');
    const routes: string[] = [];
    const pattern = /app\s*\.\s*(get|post|put|patch|delete)\(\s*'([^']+)'/g;
    for (const match of source.matchAll(pattern)) {
        const method = match[1];
        const path = match[2];
        if (!method || !path) continue;
        routes.push(`${method.toUpperCase()} ${normalizePath(path)}`);
    }
    return routes;
}

describe('API route/spec contract', () => {
    it('documents every Express route and method in docs/openapi.json', () => {
        const routeFiles = listRouteFiles(join(root, 'src/modules'));
        const actualRoutes = [...staticAppRoutes(), ...routeFiles.flatMap(routesFromFile)].sort();

        const specRoutes = Object.entries(openapi.paths)
            .flatMap(([path, operations]) =>
                Object.keys(operations)
                    .filter((method) => httpMethods.has(method))
                    .map((method) => `${method.toUpperCase()} ${normalizePath(path)}`),
            )
            .sort();

        expect(actualRoutes).toEqual(specRoutes);
    });

    it('accepts deterministic fallback provider in OpenAPI and report contract', () => {
        expect(openapi.components.schemas.AiReportProvider?.enum).toContain('deterministic');
        const deterministic = new DeterministicAnalysisEngine().analyze({
            profile: {
                handle: 'tourist',
                rank: null,
                maxRank: null,
                rating: null,
                maxRating: null,
                contribution: null,
                friendOfCount: null,
                registrationTimeSeconds: null,
            },
            submissions: [],
            ratingChanges: [],
        });
        const report = {
            schemaVersion: '1.0.0',
            ...deterministic,
            metadata: {
                analysisId: 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c',
                generatedAt: '2026-01-03T10:15:00.000Z',
                analysisWindow: { startAt: null, endAt: null },
                source: {
                    provider: 'codeforces',
                    handle: 'tourist',
                    submissionsFetched: 0,
                    ratingChangesFetched: 0,
                },
                metricVersion: '1.0.0',
                ai: { provider: 'deterministic', model: 'deterministic-fallback', promptVersion: '1.1.0' },
            },
            interpretations: buildDeterministicSections(deterministic),
        };
        expect(analysisReportV1Schema.safeParse(report).success).toBe(true);
    });

    it('defines request bodies and schemas for auth body endpoints', () => {
        const expected: Record<string, { schema: string; required: string[] }> = {
            '/api/v1/auth/signup': {
                schema: 'SignupRequest',
                required: ['username', 'email', 'password'],
            },
            '/api/v1/auth/email-verifications/confirm': {
                schema: 'EmailVerificationConfirmRequest',
                required: ['email', 'code'],
            },
            '/api/v1/auth/email-verifications/resend': {
                schema: 'EmailResendRequest',
                required: ['email'],
            },
            '/api/v1/auth/login': {
                schema: 'LoginRequest',
                required: ['identifier', 'password'],
            },
            '/api/v1/auth/login/two-factor': {
                schema: 'TwoFactorLoginRequest',
                required: ['email', 'code', 'challengeToken'],
            },
            '/api/v1/auth/login/two-factor/resend': {
                schema: 'TwoFactorResendRequest',
                required: ['email', 'challengeToken'],
            },
            '/api/v1/auth/password/forgot': {
                schema: 'ForgotPasswordRequest',
                required: ['email'],
            },
            '/api/v1/auth/password/reset': {
                schema: 'ResetPasswordRequest',
                required: ['email', 'token', 'newPassword'],
            },
            '/api/v1/auth/reactivate': {
                schema: 'ReactivateRequest',
                required: ['email', 'password'],
            },
        };

        for (const [path, expectation] of Object.entries(expected)) {
            const operation = openapi.paths[path]?.post as
                | {
                      requestBody?: {
                          required?: boolean;
                          content?: Record<string, { schema?: { $ref?: string } }>;
                      };
                  }
                | undefined;
            expect(operation).toBeDefined();
            expect(operation?.requestBody?.required).toBe(true);
            expect(operation?.requestBody?.content?.['application/json']?.schema?.$ref).toBe(
                `#/components/schemas/${expectation.schema}`,
            );
            expect(openapi.components.schemas[expectation.schema]?.required).toEqual(expectation.required);
        }
    });
});
