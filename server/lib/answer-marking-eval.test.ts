import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

import {
  confusedAnswers,
  replayDisputes,
  ruling,
  scoreMarking,
  type MarkingCase,
  type ReplayDispute,
  type ReplayQuestion,
} from './answer-marking-eval';

const cases = JSON.parse(
  readFileSync(path.join(process.cwd(), 'test/fixtures/benchmark/answer-marking.json'), 'utf8')
) as MarkingCase[];

const question = (over: Partial<ReplayQuestion> = {}): ReplayQuestion => ({
  id: 'one',
  question: 'Which made-up bird has a long neck?',
  answer: 'Longneck',
  acceptableAnswers: [],
  status: 'approved',
  ...over,
});

const dispute = (over: Partial<ReplayDispute> = {}): ReplayDispute => ({
  id: 'd1',
  questionId: 'one',
  questionText: 'Which made-up bird has a long neck?',
  correctAnswer: 'Longneck',
  submittedAnswer: 'Tallbird',
  status: 'pending',
  outcome: null,
  ...over,
});

const replay = (d: ReplayDispute, q = question()) => replayDisputes([d], new Map([[q.id, q]]));

describe('fair marking cases', () => {
  const score = scoreMarking(cases);

  it('has not got worse', () => {
    expect(score.regressions).toEqual([]);
  });

  it('has no known gap that already passes (remove its knownGap flag)', () => {
    expect(score.fixedGaps).toEqual([]);
  });

  it('tests both directions with unique ids', () => {
    expect(score.fair).toBeGreaterThanOrEqual(10);
    expect(score.wrong).toBeGreaterThanOrEqual(10);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  });

  it('reports a new failure as a regression, and a passing gap as fixed', () => {
    const base = { id: 'x', answer: 'Giraffe', acceptableAnswers: [], pattern: '' };
    expect(scoreMarking([{ ...base, typed: 'Zebra', fair: true }]).regressions).toEqual(['x']);
    expect(
      scoreMarking([{ ...base, typed: 'Giraffe', fair: true, knownGap: true }]).fixedGaps
    ).toEqual(['x']);
  });
});

describe('replayDisputes', () => {
  it('lists an answer people accepted that the game still refuses, by id only', () => {
    const result = replay(dispute({ outcome: 'approved' }));
    expect(result.stillRefused).toEqual([{ disputeId: 'd1', questionId: 'one' }]);
    expect(JSON.stringify(result)).not.toMatch(/Longneck|Tallbird/);
  });

  it('passes once the answer is on the accepted list', () => {
    const result = replay(
      dispute({ outcome: 'approved' }),
      question({ acceptableAnswers: ['Tallbird'] })
    );
    expect(result).toMatchObject({ ruled: 1, matching: 1, stillRefused: [] });
  });

  it('catches an accepted answer that people refused', () => {
    const result = replay(dispute({ status: 'rejected', submittedAnswer: 'Longnec' }));
    expect(result.wronglyAccepted).toHaveLength(1);
  });

  it("lets the owner's decision win over the room's vote", () => {
    expect(ruling(dispute({ status: 'rejected', outcome: 'approved' }))).toBe('refuse');
    expect(ruling(dispute({ status: 'resolved', outcome: 'rejected' }))).toBe('accept');
    expect(ruling(dispute())).toBeNull();
  });

  it('does not read a dispute closed after review as a ruling', () => {
    const closed = { status: 'resolved', resolutionNote: 'Closed after review: question fixed' };
    expect(ruling(dispute(closed))).toBeNull();
    expect(ruling(dispute({ ...closed, outcome: 'rejected' }))).toBe('refuse');
    expect(ruling(dispute({ ...closed, resolutionNote: 'Accepted by admin' }))).toBe('accept');
  });

  it('skips rewritten, retired and missing questions', () => {
    const d = dispute({ outcome: 'approved' });
    expect(replay(d, question({ question: 'A new wording?' })).outOfDate).toBe(1);
    expect(replay(d, question({ status: 'rejected' })).outOfDate).toBe(1);
    expect(replayDisputes([d], new Map()).outOfDate).toBe(1);
    expect(replay(dispute()).waiting).toBe(1);
  });
});

describe('confusedAnswers', () => {
  it('finds different answers marked as the same, but not shared answers', () => {
    const pairs = confusedAnswers([
      question({ id: 'cold', answer: 'Hypothermia' }),
      question({ id: 'hot', answer: 'Hyperthermia' }),
      question({ id: 'cold-again', answer: 'Hypothermia' }),
      question({ id: 'retired', answer: 'Hypothermias', status: 'rejected' }),
    ]);
    expect(pairs).toContainEqual({ questionId: 'cold', acceptsAnswerOf: 'hot' });
    expect(pairs.some((p) => p.questionId === 'cold' && p.acceptsAnswerOf === 'cold-again')).toBe(
      false
    );
    expect(JSON.stringify(pairs)).not.toContain('retired');
  });
});
