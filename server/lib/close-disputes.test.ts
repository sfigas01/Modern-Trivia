import { describe, expect, it } from 'vitest';

import {
  closePlanSchema,
  planCloses,
  REVIEW_NOTE_PREFIX,
  stillAsPlanned,
  undoCloses,
  unverified,
  type DisputeState,
} from './close-disputes';

const state = (id: string, status = 'pending', resolutionNote: string | null = null) =>
  [id, { id, status, resolutionNote }] as [string, DisputeState];
const plan = [{ id: 'a', status: 'resolved' as const, reason: 'question fixed' }];
const note = `${REVIEW_NOTE_PREFIX}: question fixed`;

describe('closing disputes', () => {
  it('closes a pending dispute and marks it as reviewed', () => {
    const { changes, problems } = planCloses(plan, new Map([state('a')]));
    expect(problems).toEqual([]);
    expect(changes).toEqual([
      {
        id: 'a',
        from: { status: 'pending', resolutionNote: null },
        to: { status: 'resolved', resolutionNote: note },
      },
    ]);
  });

  it('never overwrites a ruling, and reports unknown ids', () => {
    const ruled = planCloses(plan, new Map([state('a', 'rejected', 'Rejected by admin')]));
    expect(ruled.changes).toEqual([]);
    expect(ruled.problems).toHaveLength(1);
    expect(planCloses(plan, new Map()).problems).toEqual(['a: not found']);
  });

  it('skips a dispute it has already closed', () => {
    const again = planCloses(plan, new Map([state('a', 'resolved', note)]));
    expect(again).toEqual({ changes: [], alreadyDone: 1, problems: [] });
  });

  it('undoes its own change, but not one made since', () => {
    const { changes } = planCloses(plan, new Map([state('a')]));
    expect(undoCloses(changes, new Map([state('a', 'resolved', note)])).changes[0].to).toEqual({
      status: 'pending',
      resolutionNote: null,
    });
    expect(undoCloses(changes, new Map([state('a', 'rejected', 'x')]))).toEqual({
      changes: [],
      skipped: ['a'],
    });
  });

  it('notices a ruling made after the plan was read', () => {
    const [change] = planCloses(plan, new Map([state('a')])).changes;
    expect(stillAsPlanned(change, new Map([state('a')]))).toBe(true);
    expect(stillAsPlanned(change, new Map([state('a', 'rejected', 'Rejected by admin')]))).toBe(
      false
    );
    expect(stillAsPlanned(change, new Map())).toBe(false);
  });

  it('reports a change the read-back does not show', () => {
    const { changes } = planCloses(plan, new Map([state('a')]));
    expect(unverified(changes, new Map([state('a')]))).toEqual(['a']);
    expect(unverified(changes, new Map([state('a', 'resolved', note)]))).toEqual([]);
  });

  it('refuses a plan that lists an id twice', () => {
    expect(closePlanSchema.safeParse([...plan, ...plan]).success).toBe(false);
  });
});
