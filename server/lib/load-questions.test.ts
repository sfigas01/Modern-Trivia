import { describe, expect, it } from 'vitest';

import { buildUndo, type CurrentQuestion } from './apply-decisions';
import {
  describeLoad,
  loadBatchSchema,
  matchesLive,
  planLoad,
  undoEntry,
  type LoadEntry,
} from './load-questions';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const raw = (over: Record<string, unknown> = {}, row = '1') => ({
  row,
  question: {
    id: ID,
    category: 'Technology',
    difficulty: 'Medium',
    question: 'Which museum founder kept a pet goose in the lobby for eleven years?',
    answer: 'Ada Example',
    acceptableAnswers: ['Example'],
    explanation: 'Ada Example kept the goose until the museum moved across town.',
    pillar: 'GlobalEh',
    tags: ['Global', 'GlobalEh', 'Technology'],
    sourceUrl: 'https://en.wikipedia.org/wiki/Widget_Museum',
    status: 'approved',
    ...over,
  },
});
const batch = (...items: unknown[]): LoadEntry[] => loadBatchSchema.parse(items);
const liveOf = (...rows: CurrentQuestion[]) => new Map(rows.map((q) => [q.id, q]));

describe('loadBatchSchema', () => {
  it('needs a fixed UUID, approved status, a source and a known category', () => {
    for (const bad of [
      { id: 'q1' },
      { status: 'pending' },
      { sourceUrl: undefined },
      { category: 'Nope' },
      { answer: '' },
    ]) {
      expect(loadBatchSchema.safeParse([raw(bad)]).success).toBe(false);
    }
    expect(loadBatchSchema.safeParse([raw()]).success).toBe(true);
  });
});

describe('planLoad', () => {
  it('loads a new question', () => {
    const plan = planLoad(batch(raw()), liveOf());
    expect(plan).toMatchObject({ alreadyLoaded: 0, problems: [] });
    expect(plan.toLoad).toHaveLength(1);
  });

  it('skips a question that is already loaded, so a rerun is safe', () => {
    const entries = batch(raw());
    const plan = planLoad(entries, liveOf(entries[0].question as unknown as CurrentQuestion));
    expect(plan).toMatchObject({ toLoad: [], alreadyLoaded: 1, problems: [] });
  });

  it('refuses a question whose own words the game would accept', () => {
    const copied = raw({ question: 'What does QZX stand for?', acceptableAnswers: ['QZX'] });
    expect(planLoad(batch(copied), liveOf()).problems).toEqual(['1: answer_leakage']);
  });

  it('refuses an id that holds other content', () => {
    const live = { ...raw().question, answer: 'Someone Else' } as unknown as CurrentQuestion;
    expect(planLoad(batch(raw()), liveOf(live)).problems).toHaveLength(1);
  });

  it('refuses text already in the library, or twice in the batch', () => {
    const live = { ...raw().question, id: OTHER } as unknown as CurrentQuestion;
    expect(planLoad(batch(raw()), liveOf(live)).problems).toHaveLength(1);
    expect(planLoad(batch(raw(), raw({ id: OTHER }, '2')), liveOf()).problems).toHaveLength(1);
  });

  it('refuses a question with a high-severity quality finding', () => {
    const entries = batch(raw({ question: 'Which goose did Ada Example keep in the lobby?' }));
    expect(planLoad(entries, liveOf()).problems.length).toBeGreaterThan(0);
  });
});

describe('output and undo', () => {
  it('shows no question text and no answer', () => {
    const lines = describeLoad(batch(raw())).join('\n');
    expect(lines).toContain('11111111');
    expect(lines).not.toMatch(/goose|Ada/);
  });

  it('writes a log line that apply:decisions can undo', () => {
    const [undo] = buildUndo([undoEntry(batch(raw())[0])]);
    expect(undo).toMatchObject({ field: 'status', oldValue: 'approved', newValue: 'rejected' });
  });

  it('notices a question that did not read back as sent', () => {
    const [entry] = batch(raw());
    const live = { ...raw().question } as unknown as CurrentQuestion;
    expect(matchesLive(entry, live)).toBe(true);
    expect(matchesLive(entry, { ...live, explanation: 'Changed.' })).toBe(false);
    expect(matchesLive(entry, undefined)).toBe(false);
  });
});
