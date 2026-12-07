import type { Express, NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createQueryMock } from './test/dbMock';
import { buildTestApp } from './test/testApp';

// STE-326: reject and promote-after-a-fix store optional reasons and a note with the question in
// `aiAnalysis.review`; a summary route counts them per topic. No OpenAI calls. Synthetic data.

const dbMocks = vi.hoisted(() => ({
  delete: vi.fn(),
  insert: vi.fn(),
  select: vi.fn(),
  selectDistinct: vi.fn(),
  update: vi.fn(),
}));

type TestUser = { claims: { sub: string }; expires_at: number };

const authMocks = vi.hoisted(() => ({
  isAuthenticated: vi.fn((_req: Request, _res: Response, next: NextFunction) => next()),
  registerAuthRoutes: vi.fn(),
  setupAuth: vi.fn(),
}));

vi.mock('./db', () => ({ db: dbMocks }));
vi.mock('./auth', () => authMocks);
vi.mock('openai', () => ({
  default: class FakeOpenAI {
    chat = { completions: { create: vi.fn() } };
    responses = { create: vi.fn() };
  },
}));
vi.mock('./lib/subjectivity-enricher', () => ({ enrichSubjectiveFindings: vi.fn() }));
vi.mock('./lib/ai', () => ({ analyzeDispute: vi.fn() }));
vi.mock('./lib/guardian', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/guardian')>();
  return { ...actual, generateQuestions: vi.fn() };
});
vi.mock('./lib/question-evidence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/question-evidence')>();
  return { ...actual, checkQuestionsEvidence: vi.fn() };
});
vi.mock('./lib/field-fix', () => ({ getAiFieldFix: vi.fn() }));
vi.mock('./lib/question-quality-audit', () => ({ auditQuestionQuality: vi.fn() }));
vi.mock('./lib/duplicate-detector', () => ({ detectDuplicates: vi.fn() }));
vi.mock('./lib/verifier', () => ({ batchFactCheck: vi.fn() }));
vi.mock('./lib/topic-context', () => ({ selectTopicContext: vi.fn(() => []) }));
vi.mock('./lib/novelty-filter', () => ({ filterNovelQuestions: vi.fn() }));

const adminRole = { userId: 'admin-user' };
const passEvidence = { decision: 'pass', holdReasons: [] };

type ReviewSet = {
  status?: string;
  aiAnalysis: {
    topic?: string;
    evidence?: unknown;
    sourceCheck?: unknown;
    review?: {
      action: string;
      reasons: string[];
      note?: string;
      topic: string;
      reviewedBy: string | null;
      reviewedAt: string;
    };
  };
};

function mockCurrent(current: { aiAnalysis: unknown; category: string } | null) {
  dbMocks.select
    .mockReturnValueOnce(createQueryMock([adminRole]))
    .mockReturnValueOnce(createQueryMock(current ? [current] : []));
  const updateQuery = createQueryMock([{ id: 'q-1', status: 'rejected' }]);
  dbMocks.update.mockReturnValue(updateQuery);
  return updateQuery;
}

beforeEach(() => {
  vi.resetAllMocks();
  authMocks.isAuthenticated.mockImplementation((_req, _res, next) => next());
  authMocks.setupAuth.mockImplementation(async (app: Express) => {
    app.use((req, _res, next) => {
      (req as Request & { user: TestUser }).user = {
        claims: { sub: 'admin-user' },
        expires_at: Date.now(),
      };
      next();
    });
  });
});
afterEach(() => vi.restoreAllMocks());

describe('POST /api/staging/:id/reject — review reasons (STE-326)', () => {
  it('rejects with no body in one click and still records the review', async () => {
    const updateQuery = mockCurrent({
      aiAnalysis: { topic: 'Zorbleton', evidence: passEvidence },
      category: 'History',
    });

    await request(await buildTestApp())
      .post('/api/staging/q-1/reject')
      .expect(200);

    const set = updateQuery.set.mock.calls[0][0] as ReviewSet;
    expect(set.status).toBe('rejected');
    // The row is kept with its earlier analysis; the review is added next to it.
    expect(set.aiAnalysis.evidence).toEqual(passEvidence);
    expect(set.aiAnalysis.review).toMatchObject({
      action: 'rejected',
      reasons: [],
      topic: 'Zorbleton',
      reviewedBy: 'admin-user',
    });
    expect(set.aiAnalysis.review).not.toHaveProperty('note');
    expect(Number.isNaN(Date.parse(set.aiAnalysis.review!.reviewedAt))).toBe(false);
    expect(dbMocks.delete).not.toHaveBeenCalled();
  });

  it('stores the reasons and the note', async () => {
    const updateQuery = mockCurrent({ aiAnalysis: { topic: 'Zorbleton' }, category: 'History' });

    await request(await buildTestApp())
      .post('/api/staging/q-1/reject')
      .send({ reasons: ['too_obscure', 'not_fun'], note: 'Nobody has heard of this.' })
      .expect(200);

    const set = updateQuery.set.mock.calls[0][0] as ReviewSet;
    expect(set.aiAnalysis.review).toMatchObject({
      action: 'rejected',
      reasons: ['too_obscure', 'not_fun'],
      note: 'Nobody has heard of this.',
      topic: 'Zorbleton',
    });
  });

  it('falls back to the category as the topic for questions staged before STE-326', async () => {
    const updateQuery = mockCurrent({ aiAnalysis: null, category: 'History' });

    await request(await buildTestApp())
      .post('/api/staging/q-1/reject')
      .send({ reasons: ['too_vague'] })
      .expect(200);

    expect((updateQuery.set.mock.calls[0][0] as ReviewSet).aiAnalysis.review?.topic).toBe(
      'History'
    );
  });

  it('returns 422 for an unknown reason and 404 for a missing question', async () => {
    dbMocks.select.mockReturnValueOnce(createQueryMock([adminRole]));
    await request(await buildTestApp())
      .post('/api/staging/q-1/reject')
      .send({ reasons: ['boring'] })
      .expect(422);
    expect(dbMocks.update).not.toHaveBeenCalled();

    mockCurrent(null);
    await request(await buildTestApp())
      .post('/api/staging/missing/reject')
      .expect(404);
    expect(dbMocks.update).not.toHaveBeenCalled();
  });
});

describe('POST /api/staging/:id/promote — promote after a fix (STE-326)', () => {
  it('records a "fixed" review when reasons are sent', async () => {
    const updateQuery = mockCurrent({
      aiAnalysis: { topic: 'Zorbleton', evidence: passEvidence },
      category: 'History',
    });

    await request(await buildTestApp())
      .post('/api/staging/q-1/promote')
      .send({ reasons: ['multiple_answers'], note: 'Added an accepted answer.' })
      .expect(200);

    const set = updateQuery.set.mock.calls[0][0] as ReviewSet;
    expect(set.status).toBe('approved');
    expect(set.aiAnalysis.review).toMatchObject({
      action: 'fixed',
      reasons: ['multiple_answers'],
      note: 'Added an accepted answer.',
      topic: 'Zorbleton',
    });
  });

  it('keeps the source check alongside the review for a held question', async () => {
    const updateQuery = mockCurrent({
      aiAnalysis: { evidence: { decision: 'hold', holdReasons: ['time_sensitive'] } },
      category: 'History',
    });

    await request(await buildTestApp())
      .post('/api/staging/q-1/promote')
      .send({ sourceChecked: true, reasons: ['wrong_or_outdated'] })
      .expect(200);

    const set = updateQuery.set.mock.calls[0][0] as ReviewSet;
    expect(set.aiAnalysis.sourceCheck).toBeDefined();
    expect(set.aiAnalysis.review?.action).toBe('fixed');
  });

  it('records no review for a plain promote', async () => {
    const updateQuery = mockCurrent({
      aiAnalysis: { evidence: passEvidence },
      category: 'History',
    });

    await request(await buildTestApp())
      .post('/api/staging/q-1/promote')
      .expect(200);

    expect((updateQuery.set.mock.calls[0][0] as ReviewSet).aiAnalysis).not.toHaveProperty('review');
  });

  it('returns 422 for an unknown reason', async () => {
    dbMocks.select.mockReturnValueOnce(createQueryMock([adminRole]));
    await request(await buildTestApp())
      .post('/api/staging/q-1/promote')
      .send({ reasons: ['boring'] })
      .expect(422);
    expect(dbMocks.update).not.toHaveBeenCalled();
  });
});

describe('GET /api/staging/review-reasons (STE-326)', () => {
  it('returns per-topic counts without notes', async () => {
    const review = (action: string, topic: string, reasons: string[], note?: string) => ({
      aiAnalysis: { review: { action, topic, reasons, note, reviewedBy: 'a', reviewedAt: 'x' } },
    });
    dbMocks.select
      .mockReturnValueOnce(createQueryMock([adminRole]))
      .mockReturnValueOnce(
        createQueryMock([
          review('rejected', 'Zorbleton', ['too_vague'], 'The answer is Glassium'),
          review('rejected', 'Zorbleton', []),
          review('fixed', 'Zorbleton', ['multiple_answers']),
        ])
      );

    const response = await request(await buildTestApp())
      .get('/api/staging/review-reasons')
      .expect(200);

    expect(response.body.topics).toHaveLength(1);
    expect(response.body.topics[0]).toMatchObject({
      topic: 'Zorbleton',
      rejected: 2,
      rejectedWithoutReason: 1,
      fixed: 1,
    });
    expect(response.body.topics[0].rejectedByReason.too_vague).toBe(1);
    expect(JSON.stringify(response.body)).not.toContain('Glassium');
  });

  it('returns 500 when the query fails', async () => {
    dbMocks.select.mockReturnValueOnce(createQueryMock([adminRole])).mockImplementationOnce(() => {
      throw new Error('db down');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await request(await buildTestApp())
      .get('/api/staging/review-reasons')
      .expect(500);
  });
});
