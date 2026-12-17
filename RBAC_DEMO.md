# RBAC Demo — User, Admin, and Coach Roles

Interactive local demo for PR #3 (`feat/rbac-roles`).

## Demo accounts

Created in local PostgreSQL by `scripts/rbac-demo.ts`:

| Role | Username | Email | Password |
|---|---|---|---|
| Admin | `rbac_demo_admin` | `rbac_demo_admin@example.com` | `DemoPass123!` |
| Coach | `rbac_demo_coach` | `rbac_demo_coach@example.com` | `DemoPass123!` |
| User / Student | `rbac_demo_student` | `rbac_demo_student@example.com` | `DemoPass123!` |

Dev/local use only. The script refuses to run when `NODE_ENV=production`.

## Generate / refresh demo data

```sh
npm run db:migrate
npx tsx scripts/rbac-demo.ts
```

The script:

- creates or refreshes the three verified demo accounts;
- logs in through the real HTTP API with session cookies and CSRF;
- assigns `rbac_demo_coach` to `rbac_demo_student` as admin;
- exercises admin, coach, and student routes;
- prints sanitized JSON output;
- deletes only the demo HTTP sessions, keeping the accounts and coach link.

## Captured live demo output

```json
{
  "credentials": [
    { "role": "admin", "username": "rbac_demo_admin", "email": "rbac_demo_admin@example.com", "password": "DemoPass123!" },
    { "role": "coach", "username": "rbac_demo_coach", "email": "rbac_demo_coach@example.com", "password": "DemoPass123!" },
    { "role": "user", "username": "rbac_demo_student", "email": "rbac_demo_student@example.com", "password": "DemoPass123!" }
  ],
  "myAccount": {
    "admin": {
      "role": "admin",
      "username": "rbac_demo_admin",
      "email": "rbac_demo_admin@example.com",
      "coachIds": []
    },
    "coach": {
      "role": "coach",
      "username": "rbac_demo_coach",
      "email": "rbac_demo_coach@example.com",
      "coachIds": []
    },
    "student": {
      "role": "user",
      "username": "rbac_demo_student",
      "email": "rbac_demo_student@example.com",
      "coachIds": ["<coach-user-id>"],
      "coaches": [
        {
          "id": "<coach-user-id>",
          "username": "rbac_demo_coach",
          "role": "coach",
          "codeforcesHandle": null,
          "isVerified": true,
          "createdAt": "2026-12-17T18:19:53.613Z",
          "displayName": null,
          "bio": null,
          "links": {
            "website": null,
            "github": null,
            "linkedin": null,
            "twitter": null,
            "codeforces": null
          },
          "avatarUrl": null
        }
      ]
    }
  },
  "admin": {
    "userCount": 5,
    "analysisCount": 3,
    "latestAuditAction": "coach_link_assigned"
  },
  "coach": {
    "students": [
      {
        "id": "<student-user-id>",
        "username": "rbac_demo_student",
        "role": "user",
        "codeforcesHandle": null,
        "isVerified": true,
        "createdAt": "2026-12-17T18:19:53.615Z",
        "displayName": null,
        "bio": null,
        "links": {
          "website": null,
          "github": null,
          "linkedin": null,
          "twitter": null,
          "codeforces": null
        },
        "avatarUrl": null
      }
    ],
    "profileFieldNames": [
      "id",
      "username",
      "role",
      "codeforcesHandle",
      "isVerified",
      "createdAt",
      "displayName",
      "bio",
      "links",
      "avatarUrl"
    ],
    "hasEmail": false,
    "assignedAnalysisCount": 0
  },
  "link": {
    "coachId": "<coach-user-id>",
    "studentId": "<student-user-id>",
    "createdBy": "<admin-user-id>",
    "createdAt": "2026-12-17T18:19:55.493Z"
  }
}
```

Key demo result: each `GET /api/v1/users/me` returns the current account's `role`; the student also receives active assigned `coachIds` and full coach summaries via `/api/v1/users/me/coaches`; the coach sees the student profile without `email`.

## How to use the demo via HTTP

Login flow:

1. `GET /api/v1/auth/csrf` with `Origin: http://localhost:3001` (or configured `FRONTEND_URL`) and keep the cookie jar.
2. `POST /api/v1/auth/login` with the same `Origin`, `X-CSRF-Token`, and body:

```json
{ "identifier": "rbac_demo_admin@example.com", "password": "DemoPass123!" }
```

3. Use the session cookie for subsequent requests. Mutations (`POST/PUT/PATCH/DELETE`) require the same `X-CSRF-Token` and exact `Origin`.

Example `GET /api/v1/users/me` as admin:

```json
{
  "data": {
    "user": {
      "id": "<user-id>",
      "username": "rbac_demo_admin",
      "email": "rbac_demo_admin@example.com",
      "role": "admin",
      "codeforcesHandle": null,
      "isVerified": true,
      "createdAt": "2026-12-17T18:19:53.611Z",
      "displayName": null,
      "bio": null,
      "links": {},
      "avatarUrl": null,
      "deactivatedAt": null,
      "hasLocalPassword": true
    },
    "coachIds": []
  }
}
```

Example student coaches response from `GET /api/v1/users/me/coaches`:

```json
{
  "data": {
    "coaches": [
      {
        "id": "<coach-user-id>",
        "username": "rbac_demo_coach",
        "role": "coach",
        "codeforcesHandle": null,
        "isVerified": true,
        "createdAt": "2026-12-17T18:19:53.613Z",
        "displayName": null,
        "bio": null,
        "links": { "website": null, "github": null, "linkedin": null, "twitter": null, "codeforces": null },
        "avatarUrl": null
      }
    ]
  }
}
```

## New routes

Base path: `/api/v1`. Admin and coach routes require session authentication and exact role; all `GET` routes have no CSRF, all mutations require CSRF.

### User role visibility

| Method | Route | Purpose |
|---|---|---|
| GET | `/users/me` | Own account with `role` and active assigned `coachIds` |
| GET | `/users/me/coaches` | Active assigned coach basic profiles (no email) |

### Admin routes

| Method | Route | Rate category | Purpose |
|---|---|---|---|
| GET | `/admin/users` | `profile-read` | List/search users: `query`, `role`, `status`, `limit`, `cursor` |
| GET | `/admin/users/:userId` | `profile-read` | Non-secret user detail + coach links |
| PATCH | `/admin/users/:userId/role` | `profile-write` | Change role `{role: "user"|"admin"|"coach"}` |
| POST | `/admin/users/:userId/deactivate` | `profile-write` | Deactivate, revoke all sessions, audit |
| POST | `/admin/users/:userId/reactivate` | `profile-write` | Clear deactivation preserving role/verification/links |
| DELETE | `/admin/users/:userId/sessions` | `profile-write` | Revoke all target sessions |
| GET | `/admin/coaches/:coachId/students` | `profile-read` | List stored coach-student links with eligibility |
| PUT | `/admin/coaches/:coachId/students/:studentId` | `profile-write` | Assign coach-student link idempotently |
| DELETE | `/admin/coaches/:coachId/students/:studentId` | `profile-write` | Remove link idempotently |
| GET | `/admin/analyses` | `profile-read` | All-user analysis list; filters `userId`, `status`, `limit`, `cursor` |
| GET | `/admin/analyses/:analysisId` | `profile-read` | Full report read-only |
| GET | `/admin/analyses/:analysisId/status` | `profile-read` | Status read-only |
| GET | `/admin/analyses/:analysisId/visualizations` | `profile-read` | Visualization data read-only |
| GET | `/admin/analyses/:analysisId/export` | `profile-read` | Export report (`markdown`/`csv`) read-only |
| GET | `/admin/audit-events` | `profile-read` | Audit list; filters `actorUserId`, `targetUserId`, `action`, `limit`, `cursor` |

### Coach routes

| Method | Route | Rate category | Purpose |
|---|---|---|---|
| GET | `/coach/students` | `profile-read` | Paginated active eligible assigned students |
| GET | `/coach/students/:studentId` | `profile-read` | Assigned student basic profile, email hidden |
| GET | `/coach/students/:studentId/analyses` | `analysis-read` | Assigned student analysis history |
| GET | `/coach/students/:studentId/analyses/:analysisId` | `analysis-read` | Assigned student full report |
| GET | `/coach/students/:studentId/analyses/:analysisId/status` | `analysis-read` | Assigned analysis status |
| GET | `/coach/students/:studentId/analyses/:analysisId/visualizations` | `analysis-read` | Assigned analysis visualizations |
| GET | `/coach/students/:studentId/analyses/:analysisId/export` | `analysis-read` | Export assigned analysis (`markdown`/`csv`) |

Coach contest reads reuse existing authenticated `GET /contests?handle=<studentHandle>` routes.

## New features

- **Single global role per account:** `user` (default), `admin`, `coach` with DB check constraint and immediate DB-backed authorization.
- **Bootstrap:** `INITIAL_ADMIN_EMAIL` promotes matching active verified account only while no active admin exists; outcomes cached (`admin_exists`/`promoted`), no-candidate retry cooldown 30s + warning; middleware covers all `/api/v1` requests including `/auth/csrf` and Vercel first request.
- **Last-active-admin protection:** `409 LAST_ADMIN_REQUIRED` across admin role/deactivation and self delete/deactivate; shared advisory lock `740001` serializes all paths.
- **Admin management:** user search/detail, role/status changes, session revocation, read-only analysis oversight, coach-student links, audit trail.
- **Persistent admin audit:** `admin_audit_events` with actor/target identity snapshots, action enum, metadata, IP, user-agent, timestamp; millisecond-precision timestamps/index via migration 010; append-only retention with revisit threshold.
- **Coach privacy/scope:** assigned active verified students only; profile fields exclude `email`/`deactivatedAt`; unassigned/ineligible students and analyses return hidden `404`; coach-side ineligibility returns `403`.
- **Student visibility:** list assigned coaches and `coachIds`.
- **Exports:** `role` included in authenticated JSON profile and CSV role column.
- **Errors:** `403 FORBIDDEN`, `404 NOT_FOUND`, `409 LAST_ADMIN_REQUIRED`, `422 ROLE_NOT_ELIGIBLE`, `422 COACH_LINK_NOT_ELIGIBLE`.

## Demo walkthrough commands

After `npx tsx scripts/rbac-demo.ts`, use the accounts in Postman/Insomnia/curl:

1. Login as admin → `GET /users/me` shows `role: "admin"`; `GET /admin/users` lists demo accounts; `GET /admin/audit-events` shows `coach_link_assigned`.
2. Login as coach → `GET /users/me` shows `role: "coach"`; `GET /coach/students` shows `rbac_demo_student`; `GET /coach/students/:studentId` has no email.
3. Login as student → `GET /users/me` shows `role: "user"` and `coachIds`; `GET /users/me/coaches` shows `rbac_demo_coach`.
4. As admin, `DELETE /admin/coaches/:coachId/students/:studentId` → coach student request then returns `404`.
5. As admin, demote coach to `user` via `PATCH /admin/users/:coachUserId/role` → coach's next `/coach/students` request returns `403`.

Full contracts: [`docs/API_ENDPOINTS.md`](docs/API_ENDPOINTS.md), [`docs/ROUTES.md`](docs/ROUTES.md), [`docs/SECURITY.md`](docs/SECURITY.md).
