import { randomBytes } from 'node:crypto';

import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { aiLimiter, apiLimiter, ROOM_ADDRESS_LIMIT, ROOM_PLAYER_LIMIT } from './rateLimiter';

type TestRequest = Request & {
  user?: {
    claims?: {
      sub?: string;
    };
  };
};

function buildLimitedApp({ trustProxy = false } = {}): Express {
  const app = express();

  if (trustProxy) {
    app.set('trust proxy', 1);
  }

  app.use((req: Request, _res: Response, next: NextFunction) => {
    const userId = req.header('x-test-user-id');

    if (userId) {
      (req as TestRequest).user = { claims: { sub: userId } };
    }

    next();
  });

  app.post('/ai', aiLimiter, (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  return app;
}

async function makeRequests(
  app: Express,
  headers: Record<string, string>,
  requestCount: number
): Promise<void> {
  for (let i = 0; i < requestCount; i++) {
    await request(app).post('/ai').set(headers).expect(200);
  }
}

describe('aiLimiter', () => {
  it('allows 20 requests and rejects the 21st request for the same user key', async () => {
    const app = buildLimitedApp();
    const headers = { 'x-test-user-id': 'rate-limit-user-quota' };

    await makeRequests(app, headers, 20);

    const response = await request(app).post('/ai').set(headers).expect(429);

    expect(response.body).toEqual({
      message: 'AI analysis rate limit exceeded. Please wait before trying again.',
    });
  });

  it('tracks authenticated users separately', async () => {
    const app = buildLimitedApp();

    await makeRequests(app, { 'x-test-user-id': 'rate-limit-user-a' }, 20);

    await request(app).post('/ai').set({ 'x-test-user-id': 'rate-limit-user-b' }).expect(200);
  });

  it('tracks unauthenticated IPs separately', async () => {
    const app = buildLimitedApp({ trustProxy: true });

    await makeRequests(app, { 'X-Forwarded-For': '203.0.113.10' }, 20);

    await request(app).post('/ai').set({ 'X-Forwarded-For': '203.0.113.11' }).expect(200);
  });
});

describe('apiLimiter', () => {
  const GENERAL_LIMIT = 100;
  const makeToken = () => randomBytes(32).toString('base64url');

  function buildApiApp(): Express {
    const app = express();
    app.set('trust proxy', 1);
    app.use('/api', apiLimiter);
    app.use('/api', (_req: Request, res: Response) => {
      res.json({ ok: true });
    });
    return app;
  }

  // Limiter counts live for the whole file, so each test uses its own address.
  async function countRefused(
    app: Express,
    address: string,
    paths: { path: string; token?: string; method?: 'get' | 'post' }[]
  ): Promise<number> {
    const server = app.listen(0);
    try {
      let refused = 0;
      const batchSize = 50;
      for (let i = 0; i < paths.length; i += batchSize) {
        const statuses = await Promise.all(
          paths.slice(i, i + batchSize).map(async ({ path, token, method = 'get' }) => {
            const call = request(server)[method](path).set('X-Forwarded-For', address);
            if (token) call.set('X-Player-Token', token);
            return (await call).status;
          })
        );
        for (const status of statuses) {
          expect([200, 429]).toContain(status);
          if (status === 429) refused++;
        }
      }
      return refused;
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  it('lets 20 players on one address poll a room every 2 seconds for a minute', async () => {
    const players = Array.from({ length: 20 }, makeToken);
    const polls = Array.from({ length: 30 }, () =>
      players.map((token) => ({ path: '/api/rooms/ABCDE?sinceVersion=3', token }))
    ).flat();

    expect(polls).toHaveLength(600);
    expect(await countRefused(buildApiApp(), '203.0.113.20', polls)).toBe(0);
  });

  it('limits one player token without blocking others on the same address', async () => {
    const app = buildApiApp();
    const flood = Array.from({ length: ROOM_PLAYER_LIMIT + 5 }, () => ({
      path: '/api/rooms/ABCDE',
      token: 'a'.repeat(43),
    }));

    expect(await countRefused(app, '203.0.113.21', flood)).toBe(5);
    expect(
      await countRefused(app, '203.0.113.21', [{ path: '/api/rooms/ABCDE', token: makeToken() }])
    ).toBe(0);
  });

  it('limits many made-up tokens from one address', async () => {
    const madeUp = Array.from({ length: ROOM_ADDRESS_LIMIT + 5 }, () => ({
      path: '/api/rooms/ABCDE',
      token: makeToken(),
    }));

    expect(await countRefused(buildApiApp(), '203.0.113.22', madeUp)).toBe(5);
  });

  it.each([
    ['other API routes', '203.0.113.23', { path: '/api/questions' }],
    ['other API routes sent a token', '203.0.113.24', { path: '/api/questions', withToken: true }],
    ['room requests with no token', '203.0.113.25', { path: '/api/rooms/ABCDE' }],
    [
      'joining, even with a token',
      '203.0.113.26',
      { path: '/api/rooms/ABCDE/join', withToken: true, method: 'post' as const },
    ],
    [
      'joining a pub room, even with a token',
      '203.0.113.28',
      { path: '/api/rooms/ABCDE/pub/join', withToken: true, method: 'post' as const },
    ],
    [
      'room requests with a malformed token',
      '203.0.113.27',
      { path: '/api/rooms/ABCDE', token: 'nope' },
    ],
  ])('keeps the general per-address limit for %s', async (_name, address, options) => {
    const { path, withToken, token, method } = options as {
      path: string;
      withToken?: boolean;
      token?: string;
      method?: 'get' | 'post';
    };
    const calls = Array.from({ length: GENERAL_LIMIT + 5 }, () => ({
      path,
      method,
      token: withToken ? makeToken() : token,
    }));

    expect(await countRefused(buildApiApp(), address, calls)).toBe(5);
  });
});
