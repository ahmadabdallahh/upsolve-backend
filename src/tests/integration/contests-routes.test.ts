import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { HttpError } from '../../utils/application-error';
import { createContestsRouter } from '../../modules/contests/contests.routes';
import { ContestService } from '../../modules/contests/contest.service';
import type {
  ContestDetailResult,
  ContestListResult,
} from '../../modules/contests/contest.analysis.types';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const listResult = {
  handle: 'tourist',
  contests: [{ contestId: 1900, contestName: 'Round 1900' }],
  nextCursor: 'next-cursor',
};
const detailResult = {
  handle: 'tourist',
  contest: { contestId: 1900, contestName: 'Round 1900' },
};

function setup() {
  const service = new ContestService(
    {
      getUserInfo: jest.fn(),
      getUserRating: jest.fn(),
      getUserStatus: jest.fn(),
      getContestList: jest.fn(),
    },
    { findById: jest.fn() },
  );
  const list = jest.spyOn(service, 'list').mockResolvedValue(listResult as ContestListResult);
  const getDetail = jest.spyOn(service, 'getDetail')
    .mockResolvedValue(detailResult as ContestDetailResult);
  const app = express();
  app.use(session({
    name: 'cfai.sid',
    secret: 'integration-session-secret-long-enough-123456',
    resave: false,
    saveUninitialized: false,
  }));
  app.get('/authenticate-test-session', (request, response) => {
    request.session.userId = userId;
    request.session.authenticatedAt = Date.now();
    response.status(204).end();
  });
  app.use('/contests', createContestsRouter(service));
  app.use(errorMiddleware);
  return { app, list, getDetail };
}

describe('contest routes', () => {
  it('requires authentication and validates query parameters', async () => {
    const { app, list } = setup();
    const anonymous = await request(app).get('/contests');
    expect(anonymous.status).toBe(401);
    expect(anonymous.body).toMatchObject({ error: { code: 'AUTH_REQUIRED' } });

    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const invalid = await client.get('/contests?limit=0');
    expect(invalid.status).toBe(422);
    expect(invalid.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    expect(list).not.toHaveBeenCalled();
  });

  it('lists contests with optional handle, limit, and cursor', async () => {
    const { app, list } = setup();
    const client = request.agent(app);
    await client.get('/authenticate-test-session');

    const response = await client.get('/contests?handle=tourist&limit=5&cursor=abc');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: listResult });
    expect(list).toHaveBeenCalledWith(
      userId,
      { handle: 'tourist', limit: 5, cursor: 'abc' },
      expect.anything(),
    );
  });

  it('returns contest detail and maps domain errors', async () => {
    const { app, list, getDetail } = setup();
    const client = request.agent(app);
    await client.get('/authenticate-test-session');

    const response = await client.get('/contests/1900?handle=tourist');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: detailResult });
    expect(getDetail).toHaveBeenCalledWith(userId, 1900, { handle: 'tourist' }, expect.anything());

    const invalid = await client.get('/contests/abc');
    expect(invalid.status).toBe(422);

    getDetail.mockRejectedValueOnce(new HttpError(404, 'CONTEST_NOT_FOUND', 'Missing contest.'));
    const missing = await client.get('/contests/9999');
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ error: { code: 'CONTEST_NOT_FOUND' } });

    list.mockRejectedValueOnce(new HttpError(
      422,
      'CODEFORCES_HANDLE_REQUIRED',
      'Provide a Codeforces handle or save one on your profile.',
    ));
    const missingHandle = await client.get('/contests');
    expect(missingHandle.status).toBe(422);
    expect(missingHandle.body).toMatchObject({ error: { code: 'CODEFORCES_HANDLE_REQUIRED' } });
  });
});
