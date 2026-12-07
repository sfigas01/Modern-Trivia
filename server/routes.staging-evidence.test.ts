import type { Express, NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createQueryMock } from './test/dbMock';
import { buildTestApp } from './test/testApp';

// STE-308: staging generation runs the Wikipedia correctness gate, and the promote routes only
// let verified questions through without a source check. No paid OpenAI or Wikipedia calls: the
// evidence check itself is mocked. All facts below are synthetic.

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

import { generateQuestions } from './lib/guardian';
import { filterNovelQuestions } from './lib/novelty-filter';
import { checkQuestionsEvidence, type QuestionEvidence } from './lib/question-evidence';

const adminRole = { userId: 'admin-user' };

const ANSWERS = { pass: 'Glassium', fail: 'Copperon', hold: 'Nobodyx' };
const QUOTE = 'The Zorbleton bridge was built from Glassium in 1850.';

function generated(id: string, answer: string) {
  return {
    id,
    category: 'History',
    difficulty: 'Easy',
    question: `Synthetic question ${id}?`,
    answer,
    acceptableAnswers: [],
    explanation: 'Synthetic explanation.',
    pillar: 'GlobalEh',
    tags: ['GlobalEh'],
    sourceUrl: null,
    sourceName: null,
    status: 'pending' as const,
    aiAnalysis: { qaFindings: [], factCheck: { verdict: 'pass', confidence: 90, reason: 'ok' } },
  };
}

function evidence(decision: QuestionEvidence['decision']): QuestionEvidence {
  return {
    version: 'question-evidence-v1',
    decision,
    verdict: decision === 'pass' ? 'supported' : decision === 'fail' ? 'contradicted' : 'not_found',
    holdReasons: decision === 'hold' ? ['no_supporting_quote'] : [],
    quoteVerified: decision !== 'hold',
    quote: decision === 'hold' ? '' : QUOTE,
    sourceUrl: 'https://en.wikipedia.org/wiki/Zorbleton',
    articles: [{ title: 'Zorbleton', url: 'https://en.wikipedia.org/wiki/Zorbleton' }],
    otherAnswers: [],
    suggestedAcceptedAnswers: [],
    timeSensitive: false,
    reason: `Mentions ${ANSWERS.pass}`,
    checkedAt: '2026-11-29T00:00:00.000Z',
    models: { query: 'fake-query', verdict: 'fake-verdict' },
  };
}

const sqlText = (where: unknown) => new PgDialect().sqlToQuery(where as SQL).sql;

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

describe('POST /api/staging/generate — correctness gate (STE-308)', () => {
  it('stages pass and hold with stored evidence, drops fail, and logs no answers', async () => {
    const batch = [
      generated('q-pass', ANSWERS.pass),
      generated('q-fail', ANSWERS.fail),
      generated('q-hold', ANSWERS.hold),
    ];
    dbMocks.select
      .mockReturnValueOnce(createQueryMock([adminRole]))
      .mockReturnValueOnce(createQueryMock([]));
    vi.mocked(generateQuestions).mockResolvedValue(batch);
    vi.mocked(filterNovelQuestions).mockResolvedValue({ kept: batch, dropped: [] });
    vi.mocked(checkQuestionsEvidence).mockResolvedValue([
      evidence('pass'),
      evidence('fail'),
      evidence('hold'),
    ]);
    const insertQuery = createQueryMock([{ id: 'q-pass' }, { id: 'q-hold' }]);
    dbMocks.insert.mockReturnValue(insertQuery);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    const response = await request(await buildTestApp())
      .post('/api/staging/generate')
      .send({ topic: 'Zorbleton', count: 3, pillar: 'GlobalEh' })
      .expect(201);

    // Every kept question went through the gate, with the topic as the theme.
    const [items] = vi.mocked(checkQuestionsEvidence).mock.calls[0];
    expect(items.map((i) => i.claim.answer)).toEqual([ANSWERS.pass, ANSWERS.fail, ANSWERS.hold]);
    expect(items.every((i) => i.theme === 'Zorbleton')).toBe(true);

    // Fail is not staged; pass and hold carry their evidence and keep Guardian's analysis.
    const staged = insertQuery.values.mock.calls[0][0] as Array<ReturnType<typeof generated>>;
    expect(staged.map((q) => q.id)).toEqual(['q-pass', 'q-hold']);
    expect(
      staged.map((q) => (q.aiAnalysis as { evidence: QuestionEvidence }).evidence.decision)
    ).toEqual(['pass', 'hold']);
    expect(staged[0].aiAnalysis.factCheck.verdict).toBe('pass');
    // STE-326: the typed topic is kept with each question for per-topic review reasons.
    expect(staged.map((q) => (q.aiAnalysis as { topic?: string }).topic)).toEqual([
      'Zorbleton',
      'Zorbleton',
    ]);

    expect(response.body).toMatchObject({
      count: 2,
      verified: 1,
      heldForSourceCheck: 1,
      droppedByCorrectnessCheck: 1,
    });

    const logged = JSON.stringify(info.mock.calls);
    expect(logged).toContain('Correctness gate dropped questions');
    expect(logged).toContain('q-fail');
    for (const secret of [...Object.values(ANSWERS), QUOTE, 'wikipedia.org']) {
      expect(logged).not.toContain(secret);
    }
  });

  it('stages nothing when every question fails the gate', async () => {
    const batch = [generated('q-fail', ANSWERS.fail)];
    dbMocks.select
      .mockReturnValueOnce(createQueryMock([adminRole]))
      .mockReturnValueOnce(createQueryMock([]));
    vi.mocked(generateQuestions).mockResolvedValue(batch);
    vi.mocked(filterNovelQuestions).mockResolvedValue({ kept: batch, dropped: [] });
    vi.mocked(checkQuestionsEvidence).mockResolvedValue([evidence('fail')]);
    vi.spyOn(console, 'info').mockImplementation(() => {});

    const response = await request(await buildTestApp())
      .post('/api/staging/generate')
      .send({ topic: 'Zorbleton', count: 1, pillar: 'GlobalEh' })
      .expect(201);

    expect(dbMocks.insert).not.toHaveBeenCalled();
    expect(response.body).toMatchObject({ count: 0, droppedByCorrectnessCheck: 1 });
  });

  it('does not run the gate when nothing survives the novelty filter', async () => {
    dbMocks.select
      .mockReturnValueOnce(createQueryMock([adminRole]))
      .mockReturnValueOnce(createQueryMock([]));
    vi.mocked(generateQuestions).mockResolvedValue([]);
    vi.mocked(filterNovelQuestions).mockResolvedValue({ kept: [], dropped: [] });

    await request(await buildTestApp())
      .post('/api/staging/generate')
      .send({ topic: 'Zorbleton', count: 1, pillar: 'GlobalEh' })
      .expect(201);
    expect(checkQuestionsEvidence).not.toHaveBeenCalled();
  });
});

describe('POST /api/staging/promote-all — verified only (STE-308)', () => {
  it('promotes only pending questions whose stored decision is pass', async () => {
    const updateQuery = createQueryMock([{ id: 'q-pass' }]);
    dbMocks.update.mockReturnValue(updateQuery);
    dbMocks.select
      .mockReturnValueOnce(createQueryMock([adminRole]))
      .mockReturnValueOnce(createQueryMock([{ count: 2 }]));
    vi.spyOn(console, 'info').mockImplementation(() => {});

    const response = await request(await buildTestApp())
      .post('/api/staging/promote-all')
      .expect(200);

    expect(response.body).toEqual({ count: 1, ids: ['q-pass'], skippedNeedsSourceCheck: 2 });
    const where = sqlText(updateQuery.where.mock.calls[0][0]);
    expect(where).toContain('"status" = $1');
    expect(where).toContain(`-> 'evidence' ->> 'decision' = 'pass'`);
  });
});

describe('POST /api/staging/:id/promote — no blind promote (STE-308)', () => {
  function mockCurrent(aiAnalysis: unknown) {
    dbMocks.select
      .mockReturnValueOnce(createQueryMock([adminRole]))
      .mockReturnValueOnce(createQueryMock([{ aiAnalysis }]));
    const updateQuery = createQueryMock([{ id: 'q-1', status: 'approved' }]);
    dbMocks.update.mockReturnValue(updateQuery);
    return updateQuery;
  }

  it('promotes a verified question in one click', async () => {
    const updateQuery = mockCurrent({ evidence: evidence('pass') });
    await request(await buildTestApp())
      .post('/api/staging/q-1/promote')
      .expect(200);
    const set = updateQuery.set.mock.calls[0][0] as { status: string; aiAnalysis: object };
    expect(set.status).toBe('approved');
    expect(set.aiAnalysis).not.toHaveProperty('sourceCheck');
  });

  it('refuses a held question without a source check', async () => {
    mockCurrent({ evidence: evidence('hold') });
    const response = await request(await buildTestApp())
      .post('/api/staging/q-1/promote')
      .send({})
      .expect(409);
    expect(response.body.code).toBe('source_check_required');
    expect(dbMocks.update).not.toHaveBeenCalled();
  });

  it('refuses an unchecked (pre-gate) question without a source check', async () => {
    mockCurrent({ qaFindings: [], factCheck: { verdict: 'pass', confidence: 99, reason: 'ok' } });
    await request(await buildTestApp())
      .post('/api/staging/q-1/promote')
      .expect(409);
    expect(dbMocks.update).not.toHaveBeenCalled();
  });

  it('promotes a held question after a source check and records who checked it', async () => {
    const updateQuery = mockCurrent({ evidence: evidence('hold') });
    await request(await buildTestApp())
      .post('/api/staging/q-1/promote')
      .send({ sourceChecked: true })
      .expect(200);
    const set = updateQuery.set.mock.calls[0][0] as {
      aiAnalysis: { evidence: QuestionEvidence; sourceCheck: { checkedBy: string } };
    };
    expect(set.aiAnalysis.evidence.decision).toBe('hold');
    expect(set.aiAnalysis.sourceCheck.checkedBy).toBe('admin-user');
  });

  it('returns 404 for a missing question and 422 for an invalid body', async () => {
    dbMocks.select
      .mockReturnValueOnce(createQueryMock([adminRole]))
      .mockReturnValueOnce(createQueryMock([]));
    await request(await buildTestApp())
      .post('/api/staging/missing/promote')
      .expect(404);

    dbMocks.select.mockReturnValueOnce(createQueryMock([adminRole]));
    await request(await buildTestApp())
      .post('/api/staging/q-1/promote')
      .send({ sourceChecked: 'yes' })
      .expect(422);
    expect(dbMocks.update).not.toHaveBeenCalled();
  });
});

describe('question edits invalidate a stored check (STE-308)', () => {
  type SetArg = { aiAnalysis?: { evidence: QuestionEvidence & { editedAfterCheckAt?: string } } };

  it('PATCH /api/questions/:id turns a pass into a hold when the answer changes', async () => {
    dbMocks.select
      .mockReturnValueOnce(createQueryMock([adminRole]))
      .mockReturnValueOnce(createQueryMock([{ aiAnalysis: { evidence: evidence('pass') } }]));
    const updateQuery = createQueryMock([{ id: 'q-1' }]);
    dbMocks.update.mockReturnValue(updateQuery);

    await request(await buildTestApp())
      .patch('/api/questions/q-1')
      .send({ answer: 'Edited answer' })
      .expect(200);

    const set = updateQuery.set.mock.calls[0][0] as SetArg;
    expect(set.aiAnalysis?.evidence.decision).toBe('hold');
    expect(set.aiAnalysis?.evidence.holdReasons).toContain('edited_after_check');
    // The old evidence is kept for reference.
    expect(set.aiAnalysis?.evidence.quote).toBe(QUOTE);
  });

  it('PATCH /api/questions/:id leaves the check alone for unrelated fields', async () => {
    dbMocks.select.mockReturnValueOnce(createQueryMock([adminRole]));
    const updateQuery = createQueryMock([{ id: 'q-1' }]);
    dbMocks.update.mockReturnValue(updateQuery);

    await request(await buildTestApp())
      .patch('/api/questions/q-1')
      .send({ difficulty: 'Hard' })
      .expect(200);

    expect(updateQuery.set.mock.calls[0][0]).not.toHaveProperty('aiAnalysis');
  });

  it('PATCH /api/admin/questions/:id/field invalidates a pass when the question text changes', async () => {
    const current = {
      ...generated('q-1', ANSWERS.pass),
      aiAnalysis: { evidence: evidence('pass') },
    };
    dbMocks.select
      .mockReturnValueOnce(createQueryMock([adminRole]))
      .mockReturnValueOnce(createQueryMock([current]));
    const updateQuery = createQueryMock([{ id: 'q-1' }]);
    dbMocks.update.mockReturnValue(updateQuery);
    dbMocks.insert.mockReturnValue(createQueryMock([]));

    await request(await buildTestApp())
      .patch('/api/admin/questions/q-1/field')
      .send({ field: 'question', value: 'An edited synthetic question?' })
      .expect(200);

    const set = updateQuery.set.mock.calls[0][0] as SetArg;
    expect(set.aiAnalysis?.evidence.decision).toBe('hold');
    expect(set.aiAnalysis?.evidence.holdReasons).toEqual(['edited_after_check']);
  });

  it('PATCH /api/admin/questions/:id/field keeps the pass when the value is unchanged', async () => {
    const current = {
      ...generated('q-1', ANSWERS.pass),
      aiAnalysis: { evidence: evidence('pass') },
    };
    dbMocks.select
      .mockReturnValueOnce(createQueryMock([adminRole]))
      .mockReturnValueOnce(createQueryMock([current]));
    const updateQuery = createQueryMock([{ id: 'q-1' }]);
    dbMocks.update.mockReturnValue(updateQuery);
    dbMocks.insert.mockReturnValue(createQueryMock([]));

    await request(await buildTestApp())
      .patch('/api/admin/questions/q-1/field')
      .send({ field: 'answer', value: ANSWERS.pass })
      .expect(200);

    expect(updateQuery.set.mock.calls[0][0]).not.toHaveProperty('aiAnalysis');
  });
});
