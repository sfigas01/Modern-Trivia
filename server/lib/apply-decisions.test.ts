import { describe, expect, it } from 'vitest';
import {
  buildUndo,
  describePlan,
  planEdits,
  planSchema,
  toBatches,
  verifyApplied,
  type CurrentQuestion,
  type PlanEntry,
} from './apply-decisions';

const live = new Map<string, CurrentQuestion>([
  [
    'q1',
    { id: 'q1', status: 'approved', question: 'Old Q?', answer: 'Old', acceptableAnswers: ['Old'] },
  ],
  ['q2', { id: 'q2', status: 'approved', question: 'Dup?', answer: 'Same' }],
]);

describe('planSchema', () => {
  it('accepts edits and retirement', () => {
    expect(() =>
      planSchema.parse([
        { row: 'B1', id: 'q1', reason: 'fix wording', changes: { question: 'New Q?' } },
        { row: 'A1', id: 'q2', reason: 'retire', changes: { status: 'rejected' } },
      ])
    ).not.toThrow();
  });

  it('accepts an empty accepted-answers list, which clears every alias', () => {
    expect(() =>
      planSchema.parse([{ row: 'B1', id: 'q1', reason: 'fix', changes: { acceptableAnswers: [] } }])
    ).not.toThrow();
    expect(() =>
      planSchema.parse([
        { row: 'B1', id: 'q1', reason: 'fix', changes: { acceptableAnswers: [''] } },
      ])
    ).toThrow();
  });

  it('refuses other statuses, unknown fields, empty changes and non-https sources', () => {
    const bad = [
      { row: 'X', id: 'q1', reason: 'r', changes: { status: 'approved' } },
      { row: 'X', id: 'q1', reason: 'r', changes: { difficulty: 'Hard' } },
      { row: 'X', id: 'q1', reason: 'r', changes: {} },
      { row: 'X', id: 'q1', reason: 'r', changes: { sourceUrl: 'http://example.com' } },
    ];
    for (const entry of bad) expect(() => planSchema.parse([entry])).toThrow();
  });
});

describe('planEdits', () => {
  it('records old values and skips fields that already match', () => {
    const plan: PlanEntry[] = [
      { row: 'B1', id: 'q1', reason: 'fix', changes: { question: 'New Q?', answer: 'Old' } },
    ];
    const { questions, problems } = planEdits(plan, live);
    expect(problems).toEqual([]);
    expect(questions[0].edits).toEqual([
      { row: 'B1', id: 'q1', field: 'question', oldValue: 'Old Q?', newValue: 'New Q?' },
    ]);
  });

  it('puts the status change last', () => {
    const plan: PlanEntry[] = [
      { row: 'A1', id: 'q1', reason: 'retire', changes: { status: 'rejected', explanation: 'x' } },
    ];
    expect(planEdits(plan, live).questions[0].edits.map((e) => e.field)).toEqual([
      'explanation',
      'status',
    ]);
  });

  it('reports unknown ids and questions planned twice', () => {
    const plan: PlanEntry[] = [
      { row: 'A1', id: 'missing', reason: 'retire', changes: { status: 'rejected' } },
      { row: 'A2', id: 'q2', reason: 'retire', changes: { status: 'rejected' } },
      { row: 'C1', id: 'q2', reason: 'retire', changes: { status: 'rejected' } },
    ];
    const { problems } = planEdits(plan, live);
    expect(problems).toHaveLength(2);
    expect(problems.join(' ')).toContain('not found');
    expect(problems.join(' ')).toContain('appears twice');
  });

  it('returns nothing to do once everything is applied', () => {
    const done = new Map(live);
    done.set('q2', { ...live.get('q2')!, status: 'rejected' });
    const plan: PlanEntry[] = [
      { row: 'A1', id: 'q2', reason: 'retire', changes: { status: 'rejected' } },
    ];
    expect(planEdits(plan, done).questions).toEqual([]);
  });
});

describe('buildUndo', () => {
  it('reverses order and swaps values', () => {
    const undo = buildUndo([
      { row: 'B1', id: 'q1', field: 'question', oldValue: 'a', newValue: 'b' },
      { row: 'B1', id: 'q1', field: 'status', oldValue: 'approved', newValue: 'rejected' },
    ]);
    expect(undo).toEqual([
      { row: 'B1', id: 'q1', field: 'status', oldValue: 'rejected', newValue: 'approved' },
      { row: 'B1', id: 'q1', field: 'question', oldValue: 'b', newValue: 'a' },
    ]);
  });
});

describe('toBatches', () => {
  it('makes a small first batch, then regular ones', () => {
    expect(toBatches([1, 2, 3, 4, 5, 6, 7], 2, 3)).toEqual([
      [1, 2],
      [3, 4, 5],
      [6, 7],
    ]);
    expect(toBatches([], 5, 20)).toEqual([]);
  });

  it('rejects batch sizes that would never finish', () => {
    expect(() => toBatches([1, 2, 3], 1, 0)).toThrow('batch size');
    expect(() => toBatches([1, 2, 3], 1, -2)).toThrow('batch size');
    expect(() => toBatches([1, 2, 3], 1, Number.NaN)).toThrow('batch size');
    expect(() => toBatches([1, 2, 3], -1, 5)).toThrow('first batch');
  });
});

describe('describePlan', () => {
  it('names fields but never values', () => {
    const { questions } = planEdits(
      [
        {
          row: 'B1',
          id: 'q1',
          reason: 'fix wording',
          changes: { answer: 'SECRET', status: 'rejected' },
        },
      ],
      live
    );
    const text = describePlan(questions).join('\n');
    expect(text).toContain('retire + edit answer');
    expect(text).not.toContain('SECRET');
  });
});

describe('verifyApplied', () => {
  it('checks every planned field', () => {
    const { questions } = planEdits(
      [{ row: 'B1', id: 'q1', reason: 'fix', changes: { question: 'New Q?' } }],
      live
    );
    expect(verifyApplied(questions[0], live.get('q1'))).toBe(false);
    expect(verifyApplied(questions[0], { ...live.get('q1')!, question: 'New Q?' })).toBe(true);
    expect(verifyApplied(questions[0], undefined)).toBe(false);
  });
});
