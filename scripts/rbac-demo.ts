import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { pool } from '../src/config/database';
import { env } from '../src/config/env';

process.env.VERCEL = '1';

const DEMO_PASSWORD = 'DemoPass123!';
const DEMO_ACCOUNTS = [
  { username: 'rbac_demo_admin', email: 'rbac_demo_admin@example.com', role: 'admin' as const },
  { username: 'rbac_demo_coach', email: 'rbac_demo_coach@example.com', role: 'coach' as const },
  { username: 'rbac_demo_student', email: 'rbac_demo_student@example.com', role: 'user' as const },
];

type DemoAccount = { id: string; username: string; email: string; role: string };

async function ensureDemoUser(
  account: (typeof DEMO_ACCOUNTS)[number],
  passwordHash: string,
): Promise<DemoAccount> {
  const result = await pool.query<DemoAccount>(
    `INSERT INTO users (id, username, email, password_hash, role, is_verified)
     VALUES ($1, $2, $3, $4, $5, true)
     ON CONFLICT (username) DO UPDATE SET
       email = EXCLUDED.email,
       password_hash = EXCLUDED.password_hash,
       role = EXCLUDED.role,
       is_verified = true,
       deactivated_at = NULL,
       updated_at = now()
     RETURNING id, username, email, role`,
    [randomUUID(), account.username, account.email, passwordHash, account.role],
  );
  const row = result.rows[0];
  if (!row) throw new Error(`Could not create demo account ${account.username}`);
  return row;
}

async function login(agent: ReturnType<typeof request.agent>, email: string) {
  const tokenResponse = await agent.get('/api/v1/auth/csrf').set('Origin', env.FRONTEND_URL);
  assert.equal(tokenResponse.status, 200);
  const csrf = tokenResponse.body.data.csrfToken as string;
  const loginResponse = await agent.post('/api/v1/auth/login')
    .set('Origin', env.FRONTEND_URL)
    .set('X-CSRF-Token', csrf)
    .send({ identifier: email, password: DEMO_PASSWORD });
  assert.equal(loginResponse.status, 200, JSON.stringify(loginResponse.body));
  return { csrf, body: loginResponse.body };
}

async function main() {
  assert.notEqual(env.NODE_ENV, 'production', 'Run demo accounts only outside production.');
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const [admin, coach, student] = await Promise.all(
    DEMO_ACCOUNTS.map((account) => ensureDemoUser(account, passwordHash)),
  );
  const { createRuntimeApp } = await import('../src/server');
  const app = createRuntimeApp();
  const adminAgent = request.agent(app);
  const coachAgent = request.agent(app);
  const studentAgent = request.agent(app);
  try {
    const adminLogin = await login(adminAgent, admin!.email);
    const coachLogin = await login(coachAgent, coach!.email);
    const studentLogin = await login(studentAgent, student!.email);

    const link = await adminAgent
      .put(`/api/v1/admin/coaches/${coach!.id}/students/${student!.id}`)
      .set('Origin', env.FRONTEND_URL)
      .set('X-CSRF-Token', adminLogin.csrf);
    assert.equal(link.status, 200, JSON.stringify(link.body));

    const adminMe = await adminAgent.get('/api/v1/users/me');
    const coachMe = await coachAgent.get('/api/v1/users/me');
    const studentMe = await studentAgent.get('/api/v1/users/me');
    const studentCoaches = await studentAgent.get('/api/v1/users/me/coaches');
    const adminUsers = await adminAgent.get('/api/v1/admin/users?limit=5');
    const coachStudents = await coachAgent.get('/api/v1/coach/students');
    const coachProfile = await coachAgent.get(`/api/v1/coach/students/${student!.id}`);
    const coachAnalyses = await coachAgent.get(`/api/v1/coach/students/${student!.id}/analyses`);
    const audit = await adminAgent.get(`/api/v1/admin/audit-events?targetUserId=${student!.id}&limit=5`);
    const adminAnalyses = await adminAgent.get('/api/v1/admin/analyses?limit=5');

    for (const response of [
      adminMe,
      coachMe,
      studentMe,
      studentCoaches,
      adminUsers,
      coachStudents,
      coachProfile,
      coachAnalyses,
      audit,
      adminAnalyses,
    ]) {
      assert.ok(response.status >= 200 && response.status < 300, `${response.status} ${JSON.stringify(response.body)}`);
    }

    const summary = {
      credentials: DEMO_ACCOUNTS.map((account) => ({
        role: account.role,
        username: account.username,
        email: account.email,
        password: DEMO_PASSWORD,
      })),
      myAccount: {
        admin: {
          role: adminLogin.body.data.user.role,
          username: freshUser(adminMe.body.data.user).username,
          email: freshUser(adminMe.body.data.user).email,
          coachIds: adminMe.body.data.coachIds,
        },
        coach: {
          role: coachLogin.body.data.user.role,
          username: freshUser(coachMe.body.data.user).username,
          email: freshUser(coachMe.body.data.user).email,
          coachIds: coachMe.body.data.coachIds,
        },
        student: {
          role: studentLogin.body.data.user.role,
          username: freshUser(studentMe.body.data.user).username,
          email: freshUser(studentMe.body.data.user).email,
          coachIds: studentMe.body.data.coachIds,
          coaches: studentCoaches.body.data.coaches,
        },
      },
      admin: {
        userCount: adminUsers.body.data.users.length,
        analysisCount: adminAnalyses.body.data.analyses.length,
        latestAuditAction: audit.body.data.events[0]?.action ?? null,
      },
      coach: {
        students: coachStudents.body.data.students,
        profileFieldNames: Object.keys(coachProfile.body.data.student),
        hasEmail: 'email' in coachProfile.body.data.student,
        assignedAnalysisCount: coachAnalyses.body.data.analyses.length,
      },
      link: link.body.data.link,
    };
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await pool.query(
      "DELETE FROM session WHERE sess->>'userId' = ANY($1::text[])",
      [[admin!.id, coach!.id, student!.id]],
    );
    await pool.end();
  }
}

function freshUser(value: Record<string, unknown>) {
  return value;
}

void main();
