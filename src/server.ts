import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { createApp } from './app';
import { env, isProductionRuntime } from './config/env';
import { pool } from './config/database';
import { createSessionMiddleware } from './config/session';
import { mailer, mailFrom } from './config/mailer';
import { AuthService } from './modules/auth/auth.service';
import { createAuthRouter } from './modules/auth/auth.routes';
import { PostgresAuthRepository } from './modules/auth/auth.repository';
import { bcryptPasswordHasher } from './modules/auth/bcrypt-password-hasher';
import { createGoogleOAuthClient } from './modules/auth/google-oauth.client';
import { PostgresGoogleOAuthRepository } from './modules/auth/google-oauth.repository';
import { GoogleOAuthService } from './modules/auth/google-oauth.service';
import { EmailChangeVerificationRepository } from './modules/auth/email-change.repository';
import { PostgresAccountRepository } from './modules/users/account.repository';
import { AccountService } from './modules/users/account.service';
import { PostgresUserRepository } from './modules/users/users.repository';
import { AuthAuditService } from './modules/audit/audit.service';
import { PostgresAuthAuditRepository } from './modules/audit/audit.repository';
import { PostgresPreferencesRepository } from './modules/users/preferences.repository';
import { PreferencesService } from './modules/users/preferences.service';
import { AvatarService } from './modules/users/avatar.service';
import { PostgresAvatarStorage } from './modules/users/avatar.storage';
import { createAvatarRouter } from './modules/users/avatar.routes';
import { PostgresSessionRepository } from './modules/users/sessions.repository';
import { SessionsService } from './modules/users/sessions.service';
import { PostgresUserExportRepository } from './modules/users/export.repository';
import { ExportService } from './modules/users/export.service';
import { UsersService } from './modules/users/users.service';
import { createUsersRouter } from './modules/users/users.routes';
import { createPreferencesRouter } from './modules/users/preferences.routes';
import { CodeforcesHttpClient } from './modules/codeforces/codeforces.client';
import { IntervalRequestGate } from './modules/codeforces/request-gate';
import { CachedCodeforcesClient } from './modules/codeforces/codeforces-cache';
import { DeterministicAnalysisEngine } from './modules/analysis/engine/analysis-engine';
import { PostgresAnalysisRepository } from './modules/analysis/analysis.repository';
import { ANALYSIS_RECOVERY_BATCH_LIMIT } from './modules/analysis/analysis-job.repository';
import { AnalysisService } from './modules/analysis/analysis.service';
import { AnalysisPipeline } from './modules/analysis/analysis.pipeline';
import { AnalysisSectionRunner } from './modules/analysis/analysis.section-runner';
import {
  ANALYSIS_RECOVERY_CONCURRENCY,
  runBounded,
} from './modules/analysis/analysis.recovery';
import { AnalysisHistoryService } from './modules/analysis/analysis-history.service';
import { AnalysisShareService } from './modules/analysis/analysis-share.service';
import { PostgresAnalysisShareRepository } from './modules/analysis/analysis-share.repository';
import { createAnalysisRouter, createSharedAnalysisRouter } from './modules/analysis/analysis.routes';
import { ContestService } from './modules/contests/contest.service';
import { ProblemsetCache } from './modules/recommendations/problemset-cache';
import { CodeforcesProblemRecommender } from './modules/recommendations/problem-recommender';
import { PostgresTrainingRepository } from './modules/training/training.repository';
import { TrainingService } from './modules/training/training.service';
import type { TrainingPlanGenerator } from './modules/training/training.types';
import { createTrainingRouter } from './modules/training/training.routes';
import { enqueueWeeklyTrainingDigestsIfDue } from './modules/training/training.digest';
import { waitUntil } from '@vercel/functions';
import { createContestsRouter } from './modules/contests/contests.routes';
import { PostgresRbacRepository } from './modules/rbac/rbac.repository';
import { RoleBootstrapService } from './modules/rbac/role-bootstrap.service';
import { PostgresAdminAuditRepository } from './modules/rbac/admin-audit.repository';
import { PostgresAdminRepository } from './modules/rbac/admin.repository';
import { AdminService } from './modules/rbac/admin.service';
import { createAdminRouter } from './modules/rbac/admin.routes';
import { PostgresCoachRepository } from './modules/rbac/coach.repository';
import { CoachService } from './modules/rbac/coach.service';
import { createCoachRouter } from './modules/rbac/coach.routes';
import { createRequireRole } from './middlewares/require-role.middleware';
import { setAccountIdentityResolver } from './middlewares/endpoint-rate-limit.middleware';
import { genai } from './config/genai';
import { GeminiAnalysisInterpreter } from './modules/ai/analysis-interpreter';
import { GeminiJsonGeneratorAdapter } from './modules/ai/gemini-json-generator';
import { PostgresGeminiBudget } from './modules/ai/gemini-budget';
import { PostgresUserAiQuota, resolvePerUserDailyBudget } from './modules/ai/ai-user-quota';
import { createAiUsageRouter } from './modules/ai/ai-usage.routes';
import { AiRuntimeResolver } from './modules/ai/ai-interpreter-factory';
import { AiSettingsService } from './modules/ai/ai-settings.service';
import { PostgresAiSettingsRepository } from './modules/ai/ai-settings.repository';
import { createAiSettingsRouter } from './modules/ai/ai-settings.routes';
import { OutboxMailService, processMailOutbox } from './modules/mail/outbox-mail.service';
import { cleanupIfDue } from './modules/ops/cleanup';
import { collectBackendHealth } from './modules/ops/health';
import { logger } from './utils/logger';
import { registerServerLifecycle } from './server-lifecycle';
import { runPendingMigrations } from './database/auto-migrate';

const outboxMailer = new OutboxMailService(pool);
const auditService = new AuthAuditService(new PostgresAuthAuditRepository(pool));
const authRepository = new PostgresAuthRepository(pool);
setAccountIdentityResolver(async (identifier) => (await authRepository.findByIdentifier(identifier))?.email);
const authService = new AuthService(
  authRepository,
  outboxMailer,
  bcryptPasswordHasher,
  {
    hmacSecret: env.TOKEN_HMAC_SECRET,
    bcryptRounds: env.BCRYPT_ROUNDS,
  },
  auditService,
);
const googleOAuthService = new GoogleOAuthService(
  new PostgresGoogleOAuthRepository(pool),
  createGoogleOAuthClient(
    env.GOOGLE_OAUTH_CLIENT_ID,
    env.GOOGLE_OAUTH_CLIENT_SECRET,
    env.GOOGLE_OAUTH_REDIRECT_URL,
  ),
  { clientId: env.GOOGLE_OAUTH_CLIENT_ID },
);
const userRepository = new PostgresUserRepository(pool);
const usersService = new UsersService(userRepository);
const avatarStorage = new PostgresAvatarStorage(pool);
const avatarService = new AvatarService(userRepository, avatarStorage);
const preferencesService = new PreferencesService(
  new PostgresPreferencesRepository(pool),
  userRepository,
  { hmacSecret: env.TOKEN_HMAC_SECRET },
);
const sessionsService = new SessionsService(new PostgresSessionRepository(pool));
const accountRepository = new PostgresAccountRepository(pool);
const exportService = new ExportService(
  userRepository,
  preferencesService,
  new PostgresUserExportRepository(pool),
  () => new Date(),
  {
    findAccount: (userId) => accountRepository.findAccount(userId),
    passwords: bcryptPasswordHasher,
    audit: auditService,
  },
);
const accountService = new AccountService(
  accountRepository,
  outboxMailer,
  bcryptPasswordHasher,
  new EmailChangeVerificationRepository(pool),
  {
    hmacSecret: env.TOKEN_HMAC_SECRET,
    bcryptRounds: env.BCRYPT_ROUNDS,
    avatarCleanup: {
      findAvatarKey: (userId) => userRepository.findAvatarKey(userId),
      remove: (key) => avatarStorage.remove(key),
    },
  },
  auditService,
);
const runtimeId = randomUUID();
const analysisRepository = new PostgresAnalysisRepository(pool, runtimeId);
const geminiBudget = new PostgresGeminiBudget(pool, env.GEMINI_DAILY_REQUEST_BUDGET);
const userAiQuota = new PostgresUserAiQuota(
  pool,
  resolvePerUserDailyBudget(env.GEMINI_DAILY_REQUEST_BUDGET, env.GEMINI_PER_USER_DAILY_BUDGET),
);
const aiSettingsService = new AiSettingsService(
  new PostgresAiSettingsRepository(pool),
  {
    reauth: {
      findAccount: (userId) => accountRepository.findAccount(userId),
      passwords: bcryptPasswordHasher,
    },
    audit: auditService,
  },
);
const aiRuntimeResolver = new AiRuntimeResolver(aiSettingsService, geminiBudget, userAiQuota);
const analysisCodeforcesClient = new CachedCodeforcesClient(new CodeforcesHttpClient({
  gate: new IntervalRequestGate(2_000, { maxQueueDepth: 8, maxWaitMs: 20_000 }),
}));
const trainingCodeforcesHttpClient = new CodeforcesHttpClient({
  gate: new IntervalRequestGate(2_000, { maxQueueDepth: 8, maxWaitMs: 20_000 }),
});
const trainingCodeforcesClient = new CachedCodeforcesClient(trainingCodeforcesHttpClient);
const problemsetCodeforcesHttpClient = new CodeforcesHttpClient({
  gate: new IntervalRequestGate(2_000, { maxQueueDepth: 4, maxWaitMs: 15_000 }),
});
const problemsetCache = new ProblemsetCache();
const loadProblemset = (signal: AbortSignal) => problemsetCodeforcesHttpClient.getProblemset(signal);
const problemRecommender = new CodeforcesProblemRecommender(
  problemsetCache,
  loadProblemset,
);
const trainingRepository = new PostgresTrainingRepository(pool);
const trainingService = new TrainingService(
  trainingRepository,
  trainingCodeforcesClient,
  problemsetCache,
  loadProblemset,
  () => new Date(),
  trainingCodeforcesHttpClient,
);
const trainingGenerator: TrainingPlanGenerator = {
  generateForAnalysis(userId, analysisId) {
    const task = trainingService.generateForAnalysis(userId, analysisId);
    try {
      waitUntil(task.catch(() => undefined));
    } catch {
      // waitUntil is unavailable when invoked outside the Vercel runtime.
    }
    return task;
  },
};
const analysisPipeline = new AnalysisPipeline(
  analysisCodeforcesClient,
  new DeterministicAnalysisEngine(),
  new AnalysisSectionRunner(new GeminiAnalysisInterpreter(
    new GeminiJsonGeneratorAdapter(genai, env.GOOGLE_GENAI_MODEL, geminiBudget),
  )),
  undefined,
  problemRecommender,
);
const analysisService = new AnalysisService(
  analysisRepository,
  analysisPipeline,
  outboxMailer,
  aiRuntimeResolver,
  trainingGenerator,
);
const analysisHistoryService = new AnalysisHistoryService(analysisRepository);
const analysisShareService = new AnalysisShareService(
  analysisRepository,
  new PostgresAnalysisShareRepository(pool),
);
const contestCodeforcesClient = new CodeforcesHttpClient({
  gate: new IntervalRequestGate(2_000, { maxQueueDepth: 16, maxWaitMs: 30_000 }),
});
const contestService = new ContestService(contestCodeforcesClient, userRepository);
const rbacRepository = new PostgresRbacRepository(pool);
const requireRole = createRequireRole(rbacRepository);
const roleBootstrapService = new RoleBootstrapService(rbacRepository, env.INITIAL_ADMIN_EMAIL);
const adminAuditRepository = new PostgresAdminAuditRepository(pool);
const adminService = new AdminService(new PostgresAdminRepository(pool, adminAuditRepository), {
  reauth: {
    findAccount: (userId) => accountRepository.findAccount(userId),
    passwords: bcryptPasswordHasher,
  },
});
const coachService = new CoachService(new PostgresCoachRepository(pool), analysisHistoryService);
const initialAdminMiddleware: RequestHandler = async (_request, _response, next) => {
  try {
    await roleBootstrapService.ensureInitialAdmin();
    next();
  } catch (error) {
    next(error);
  }
};

export function createRuntimeApp() {
  const production = env.NODE_ENV === 'production' || isProductionRuntime();
  const sessionCookie = {
    httpOnly: true,
    secure: production,
    sameSite: env.SESSION_COOKIE_SAME_SITE,
    path: '/',
  } as const;
  return createApp({
    frontendUrl: env.FRONTEND_URL,
    allowedOrigins: [...new Set([env.FRONTEND_URL, ...(env.CORS_ORIGINS ?? [])])],
    trustProxyHops: env.TRUST_PROXY_HOPS,
    sessionMiddleware: createSessionMiddleware(pool, env),
    sessionCookie,
    metrics: {
      production,
      token: env.METRICS_TOKEN,
    },
    readinessCheck: async () => { await pool.query('SELECT 1'); },
    healthCheck: () => collectBackendHealth(pool),
    authRouter: createAuthRouter(
      authService,
      {
        cookieSecure: sessionCookie.secure,
        cookieSameSite: sessionCookie.sameSite,
      },
      googleOAuthService,
      env.FRONTEND_URL,
      sessionsService,
      auditService,
    ),
    usersRouter: createUsersRouter(usersService, accountService, {
      preferences: preferencesService,
      avatar: avatarService,
      sessions: sessionsService,
      audit: auditService,
      exports: exportService,
    }),
    preferencesRouter: createPreferencesRouter(preferencesService),
    avatarRouter: createAvatarRouter(avatarService),
    sessionTracker: sessionsService,
    aiSettingsRouter: createAiSettingsRouter(aiSettingsService),
    aiUsageRouter: createAiUsageRouter(userAiQuota),
    analysisRouter: createAnalysisRouter(analysisService, analysisHistoryService, analysisShareService),
    sharedAnalysisRouter: createSharedAnalysisRouter(analysisShareService),
    contestsRouter: createContestsRouter(contestService),
    adminRouter: createAdminRouter(adminService, requireRole('admin')),
    coachRouter: createCoachRouter(coachService, requireRole('coach')),
    trainingRouter: createTrainingRouter(trainingService),
    initialAdminMiddleware,
  });
}

async function listen(): Promise<Server> {
  const app = createRuntimeApp();
  return new Promise((resolve, reject) => {
    const server = app.listen(env.PORT, () => resolve(server));
    server.once('error', reject);
  });
}

const backgroundLoopRunning = {
  recovery: false,
  outbox: false,
  cleanup: false,
  generations: false,
  digests: false,
};

export function resetBackgroundJobGuardsForTests(): void {
  backgroundLoopRunning.recovery = false;
  backgroundLoopRunning.outbox = false;
  backgroundLoopRunning.cleanup = false;
  backgroundLoopRunning.generations = false;
  backgroundLoopRunning.digests = false;
}

export function registerBackgroundJobs(): void {
  const errorName = (error: unknown): string =>
    error instanceof Error ? error.name : 'UnknownError';
  const runRecovery = () => {
    if (backgroundLoopRunning.recovery) return;
    backgroundLoopRunning.recovery = true;
    void recoverStaleAnalyses().finally(() => {
      backgroundLoopRunning.recovery = false;
    });
  };
  const runOutbox = () => {
    if (backgroundLoopRunning.outbox) return;
    backgroundLoopRunning.outbox = true;
    void processMailOutbox(pool, mailer, mailFrom)
      .catch((error: unknown) => {
        logger.error('mail_outbox.process_failed', { errorName: errorName(error) });
      })
      .finally(() => {
        backgroundLoopRunning.outbox = false;
      });
  };
  const runCleanup = () => {
    if (backgroundLoopRunning.cleanup) return;
    backgroundLoopRunning.cleanup = true;
    void cleanupIfDue(pool)
      .then((counts) => {
        if (!counts) return;
        const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
        if (total > 0) logger.info('ops.cleanup_completed', { count: total });
      })
      .catch((error: unknown) => {
        logger.error('ops.cleanup_failed', { errorName: errorName(error) });
      })
      .finally(() => {
        backgroundLoopRunning.cleanup = false;
      });
  };
  const runGenerations = () => {
    if (backgroundLoopRunning.generations) return;
    backgroundLoopRunning.generations = true;
    void drainPendingTrainingGenerations(5)
      .catch((error: unknown) => {
        logger.error('training.generation_drain_failed', { errorName: errorName(error) });
      })
      .finally(() => {
        backgroundLoopRunning.generations = false;
      });
  };
  const runDigests = () => {
    if (backgroundLoopRunning.digests) return;
    backgroundLoopRunning.digests = true;
    void enqueueWeeklyTrainingDigestsIfDue(pool, {
      hmacSecret: env.TOKEN_HMAC_SECRET,
      frontendUrl: env.FRONTEND_URL,
    })
      .catch((error: unknown) => {
        logger.error('training.weekly_digest_failed', { errorName: errorName(error) });
      })
      .finally(() => {
        backgroundLoopRunning.digests = false;
      });
  };
  const recovery = setInterval(runRecovery, 60_000);
  recovery.unref();
  const outbox = setInterval(runOutbox, 60_000);
  outbox.unref();
  const cleanup = setInterval(runCleanup, 60 * 60_000);
  cleanup.unref();
  const generations = setInterval(runGenerations, 60_000);
  generations.unref();
  const digests = setInterval(runDigests, 60 * 60_000);
  digests.unref();
  runGenerations();
  runDigests();
  runCleanup();
}

/**
 * Claims expired analyses for this process and resumes them with bounded concurrency.
 * Call after pending migrations (for example from Vercel `waitUntil`). Never throws.
 */
export async function recoverStaleAnalyses(): Promise<void> {
  try {
    for (let batch = 0; batch < 5; batch += 1) {
      const stale = await analysisRepository.recoverStale(runtimeId);
      if (stale.length > 0) logger.warn('analysis.stale_recovered', { count: stale.length });
      await runBounded(stale, ANALYSIS_RECOVERY_CONCURRENCY, async (record) => {
        try {
          await analysisService.resume(record);
        } catch (error) {
          logger.error('analysis.resume_failed', {
            analysisId: record.id,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          });
        }
      });
      if (stale.length < ANALYSIS_RECOVERY_BATCH_LIMIT) break;
    }
  } catch (error) {
    logger.error('analysis.stale_recovery_failed', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
  }
}

export async function drainPendingTrainingGenerations(limit = 5): Promise<number> {
  try {
    return await trainingService.drainPendingGenerations(limit);
  } catch (error) {
    logger.error('training.generation_drain_failed', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    return 0;
  }
}

async function startServer(): Promise<void> {
  await pool.query('SELECT 1');
  await runPendingMigrations(pool);
  await aiSettingsService.reencryptStoredKeys().catch((error: unknown) => {
    logger.error('ai_credentials.reencrypt_failed', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
  });
  await roleBootstrapService.ensureInitialAdmin();
  const server = await listen();
  registerBackgroundJobs();
  logger.info('server.started', { port: env.PORT });
  registerServerLifecycle(server);
  await recoverStaleAnalyses();
}

if (process.env.VERCEL !== '1') {
  void startServer().catch(async (error: unknown) => {
    const errorName = error instanceof Error ? error.name : 'UnknownError';
    logger.error('server.startup_failed', { errorName });
    await pool.end().catch(() => {
      logger.error('server.database_shutdown_failed');
    });
    process.exitCode = 1;
  });
}
