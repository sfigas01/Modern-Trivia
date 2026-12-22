import type { Express, NextFunction, Request, Response } from 'express';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createQueryMock } from './test/dbMock';
import { buildTestApp } from './test/testApp';

const dbMocks = vi.hoisted(() => ({
  delete: vi.fn(),
  insert: vi.fn(),
  select: vi.fn(),
  selectDistinct: vi.fn(),
  update: vi.fn(),
}));

type TestUser = { claims: { sub: string }; expires_at: number };

const authMocks = vi.hoisted(() => ({
  isAuthenticated: vi.fn((req: Request, res: Response, next: NextFunction) => {
    if (!(req as Request & { user?: TestUser }).user) {
      return res.status(401).json({ message: 'Unauthorized' });
    }
    next();
  }),
  registerAuthRoutes: vi.fn(),
  setupAuth: vi.fn(async (app: Express) => {
    app.use((req: Request, _res: Response, next: NextFunction) => {
      const userId = req.header('x-test-user-id');
      if (userId) {
        (req as Request & { user?: TestUser }).user = {
          claims: { sub: userId },
          expires_at: Math.floor(Date.now() / 1000) + 60,
        };
      }
      next();
    });
  }),
}));

vi.mock('./db', () => ({
  db: {
    delete: dbMocks.delete,
    insert: dbMocks.insert,
    select: dbMocks.select,
    selectDistinct: dbMocks.selectDistinct,
    update: dbMocks.update,
  },
}));
vi.mock('./auth', () => authMocks);
vi.mock('./lib/subjectivity-enricher', () => ({ enrichSubjectiveFindings: vi.fn() }));
vi.mock('./lib/ai', () => ({ analyzeDispute: vi.fn() }));
vi.mock('./lib/guardian', () => ({ generateQuestions: vi.fn() }));
vi.mock('./lib/field-fix', () => ({ getAiFieldFix: vi.fn() }));
vi.mock('./lib/question-quality-audit', () => ({ auditQuestionQuality: vi.fn() }));
vi.mock('./lib/duplicate-detector', () => ({ detectDuplicates: vi.fn() }));
vi.mock('./lib/verifier', () => ({ batchFactCheck: vi.fn() }));

const dialect = new PgDialect();
const render = (condition: SQL | undefined) => {
  if (!condition) return undefined;
  const { sql, params } = dialect.sqlToQuery(condition);
  return { sql, params };
};

/**
 * Wire up the mocked db: admin check, page query, count query, then the two
 * distinct lookups. The count query returns `countResult`, as Postgres would
 * for whatever filter it was given.
 */
function mockAdminQuestionList(countResult: number) {
  const adminQuery = createQueryMock([{ userId: 'admin-user' }]);
  const pageQuery = createQueryMock([{ id: 'q-1' }]);
  const countQuery = createQueryMock([{ count: countResult }]);
  dbMocks.select
    .mockReturnValueOnce(adminQuery)
    .mockReturnValueOnce(pageQuery)
    .mockReturnValueOnce(countQuery);
  dbMocks.selectDistinct
    .mockReturnValueOnce(createQueryMock([{ category: 'Science' }]))
    .mockReturnValueOnce(createQueryMock([{ pillar: 'Canada' }]));
  return { pageQuery, countQuery };
}

describe('GET /api/admin/questions total', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('filters the count query by status, the same as the page query', async () => {
    const { pageQuery, countQuery } = mockAdminQuestionList(383);
    const app = await buildTestApp();

    const response = await request(app)
      .get('/api/admin/questions?status=approved')
      .set('x-test-user-id', 'admin-user')
      .expect(200);

    expect(response.body.total).toBe(383);
    const pageWhere = pageQuery.where.mock.calls[0][0] as SQL | undefined;
    const countWhere = countQuery.where.mock.calls[0]?.[0] as SQL | undefined;
    expect(pageWhere).toBeDefined();
    expect(countWhere).toBeDefined();
    expect(render(countWhere)).toEqual(render(pageWhere));
    expect(render(countWhere)?.params).toContain('approved');
  });

  it('filters the count query by category, pillar and search together', async () => {
    const { pageQuery, countQuery } = mockAdminQuestionList(7);
    const app = await buildTestApp();

    const response = await request(app)
      .get('/api/admin/questions?status=rejected&category=Science&pillar=Canada&search=moose')
      .set('x-test-user-id', 'admin-user')
      .expect(200);

    expect(response.body.total).toBe(7);
    const countWhere = countQuery.where.mock.calls[0]?.[0] as SQL | undefined;
    expect(render(countWhere)).toEqual(render(pageQuery.where.mock.calls[0][0] as SQL));
    expect(render(countWhere)?.params).toEqual(
      expect.arrayContaining(['rejected', 'Science', 'Canada', '%moose%'])
    );
  });

  it('leaves the count query unfiltered when status is all', async () => {
    const { pageQuery, countQuery } = mockAdminQuestionList(458);
    const app = await buildTestApp();

    const response = await request(app)
      .get('/api/admin/questions?status=all')
      .set('x-test-user-id', 'admin-user')
      .expect(200);

    expect(response.body.total).toBe(458);
    expect(pageQuery.where.mock.calls[0][0]).toBeUndefined();
    expect(countQuery.where.mock.calls[0]?.[0]).toBeUndefined();
  });
});
