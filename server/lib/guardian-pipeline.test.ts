import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildTastePrompt,
  difficultyMix,
  generateSourcedQuestions,
  overlapCandidates,
  parsePlan,
  pastReviewBlock,
  pickMix,
  difficultyFromRate,
  readFactResult,
  readOverlap,
  readTasteReviews,
  readWebConfirm,
  splitSentences,
  type Draft,
  type PipelineDeps,
  type PipelineInput,
} from './guardian-pipeline';

const SOURCE = `${'The Widget Museum is a museum in Testville. '.repeat(12)}
The museum opened its doors in Testville in the spring of 1950 to great local interest.
Its founder, Ada Example, kept a pet goose in the lobby for eleven years.`;

const draft = (over: Partial<Draft> = {}): Draft => ({
  question: 'Which founder of the Widget Museum in Testville kept a pet goose in the lobby?',
  answer: 'Ada Example',
  acceptableAnswers: ['Example'],
  explanation: 'Ada Example kept the goose for eleven years. The goose was called Gerald.',
  difficulty: 'Medium',
  category: 'History & Geography',
  pillar: 'GlobalEh',
  region: 'Global',
  ...over,
});

const goodTaste = {
  id: '1',
  oneAnswer: true,
  missingAccepted: [],
  giveaway: false,
  natural: true,
  knowable: 4,
  fun: 4,
  correctPercent: 60,
  verdict: 'keep',
  problem: '',
};

const GOOSE_QUOTE = 'Its founder, Ada Example, kept a pet goose in the lobby for eleven years.';
const factReply = (explanationTwo = 'not_found') => ({
  claims: [
    { part: 'question', sentence: 0, claim: 'c', verdict: 'supported', quote: GOOSE_QUOTE },
    { part: 'answer', sentence: 0, claim: 'a', verdict: 'supported', quote: GOOSE_QUOTE },
    { part: 'explanation', sentence: 1, claim: 'e1', verdict: 'supported', quote: GOOSE_QUOTE },
    { part: 'explanation', sentence: 2, claim: 'e2', verdict: explanationTwo, quote: '' },
  ],
});

interface Replies {
  plan?: () => unknown;
  write?: () => unknown;
  rewrite?: () => unknown;
  taste?: () => unknown;
  facts?: () => unknown;
  overlap?: () => unknown;
}

function fakeDeps(replies: Replies = {}) {
  const calls: string[] = [];
  const answer = (kind: string, fallback: unknown, fn?: () => unknown) => {
    calls.push(kind);
    return JSON.stringify(fn ? fn() : fallback);
  };
  const deps: PipelineDeps = {
    async strong(prompt) {
      if (prompt.startsWith('Plan a trivia batch'))
        return answer(
          'plan',
          { subtopics: [{ subtopic: 'goose', difficulty: 'Medium', articles: ['Widget Museum'] }] },
          replies.plan
        );
      if (prompt.startsWith('Write one trivia'))
        return answer('write', { questions: [{ id: '1', ...draft() }] }, replies.write);
      if (prompt.startsWith('This trivia question'))
        return answer('rewrite', { questions: [{ id: '1', ...draft() }] }, replies.rewrite);
      if (prompt.startsWith('You are an expert'))
        return answer('solve', { answers: [{ id: '1', answers: ['Ada Example'] }] });
      if (prompt.startsWith('You review'))
        return answer('taste', { reviews: [goodTaste] }, replies.taste);
      if (prompt.startsWith('Fact-check')) return answer('facts', factReply(), replies.facts);
      if (prompt.startsWith('Compare a NEW'))
        return answer(
          'overlap',
          { relations: [{ number: 1, relation: 'fine', fix: '' }] },
          replies.overlap
        );
      throw new Error('unexpected prompt');
    },
    webResearch: vi.fn(async () => 'notes'),
    webConfirm: vi.fn(async () => '{"confirmed":true,"urls":["https://news.example/a"]}'),
    searchTitles: async () => [],
    fetchArticle: async (title) => ({
      title,
      url: `https://en.wikipedia.org/wiki/${title}`,
      text: SOURCE,
    }),
    now: () => new Date('2026-12-21T00:00:00Z'),
  };
  return { deps, calls };
}

const input = (over: Partial<PipelineInput> = {}): PipelineInput => ({
  topic: 'Museums',
  count: 1,
  fallbackPillar: 'GlobalEh',
  library: [],
  ...over,
});

describe('generateSourcedQuestions', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('does not add an accepted answer that players could copy from the question', async () => {
    const { deps } = fakeDeps({
      taste: () => ({ reviews: [{ ...goodTaste, missingAccepted: ['Widget Museum', 'Ada E'] }] }),
    });
    const { questions } = await generateSourcedQuestions(input(), deps);
    expect(questions[0].acceptableAnswers).toEqual(['Example', 'Ada E']);
  });

  it('delivers a checked question and cuts the explanation sentence no source supports', async () => {
    const { deps } = fakeDeps();
    const { questions, stats } = await generateSourcedQuestions(input(), deps);
    expect(questions).toHaveLength(1);
    expect(questions[0].explanation).toBe('Ada Example kept the goose for eleven years.');
    expect(questions[0].status).toBe('pending');
    expect(questions[0].aiAnalysis.evidence.decision).toBe('pass');
    expect(questions[0].aiAnalysis.evidence.quote).toBe(GOOSE_QUOTE);
    expect(stats).toMatchObject({ drafted: 1, delivered: 1, explanationsTrimmed: 1 });
    expect(deps.webConfirm).not.toHaveBeenCalled();
  });

  it('rewrites a draft that fails the taste review, then checks it again', async () => {
    let first = true;
    const { deps, calls } = fakeDeps({
      taste: () => {
        const review = first
          ? { ...goodTaste, giveaway: true, verdict: 'fix', problem: 'Too obvious.' }
          : goodTaste;
        first = false;
        return { reviews: [review] };
      },
    });
    const { questions, stats } = await generateSourcedQuestions(input(), deps);
    expect(questions).toHaveLength(1);
    expect(stats.rewritten).toBe(1);
    expect(calls.filter((c) => c === 'taste')).toHaveLength(2);
  });

  it('asks once for a harder angle, then keeps a good question that still plays easier', async () => {
    const { deps } = fakeDeps({
      plan: () => ({
        subtopics: [{ subtopic: 'goose', difficulty: 'Hard', articles: ['Widget Museum'] }],
      }),
    });
    const { questions, stats } = await generateSourcedQuestions(input(), deps);
    expect(stats.rewritten).toBe(1);
    expect(questions[0].difficulty).toBe('Medium');
  });

  it('labels difficulty from the expected correct rate', () => {
    expect([95, 75, 74, 45, 44, 0].map(difficultyFromRate)).toEqual([
      'Easy',
      'Easy',
      'Medium',
      'Medium',
      'Hard',
      'Hard',
    ]);
    expect(difficultyFromRate(undefined)).toBeNull();
    expect(difficultyFromRate(120)).toBeNull();
  });

  it('rewrites a draft whose trimmed explanation says almost nothing', async () => {
    let first = true;
    const { deps } = fakeDeps({
      write: () => ({
        questions: [{ id: '1', ...draft({ explanation: 'It was Ada Example. She sang too.' }) }],
      }),
      facts: () => {
        const reply = factReply(first ? 'not_found' : 'supported');
        first = false;
        return reply;
      },
    });
    const { questions, stats } = await generateSourcedQuestions(input(), deps);
    expect(stats.rewritten).toBe(1);
    expect(questions[0].explanation).not.toContain('It was Ada Example.');
  });

  it('drops a draft whose answer the sources never confirm, and stops after the top-ups', async () => {
    const { deps, calls } = fakeDeps({ facts: () => ({ claims: [] }) });
    const { questions, stats } = await generateSourcedQuestions(input(), deps);
    expect(questions).toEqual([]);
    expect(stats.dropped.facts).toBe(3);
    expect(calls.filter((c) => c === 'plan')).toHaveLength(3);
  });

  it('drops a draft that keeps giving away a library question', async () => {
    const { deps } = fakeDeps({
      overlap: () => ({ relations: [{ number: 1, relation: 'giveaway', fix: 'x' }] }),
    });
    const library = [
      { id: 'q1', question: 'Who founded the Widget Museum?', answer: 'Ada Example' },
    ];
    const { questions, stats } = await generateSourcedQuestions(input({ library }), deps);
    expect(questions).toEqual([]);
    expect(stats.dropped.duplicate_or_giveaway).toBe(3);
  });

  it('needs a second source for a changeable fact', async () => {
    const recent = {
      id: '1',
      ...draft({ question: 'Which founder currently keeps a pet goose?' }),
    };
    const { deps } = fakeDeps({
      write: () => ({ questions: [recent] }),
      rewrite: () => ({ questions: [recent] }),
    });
    deps.webConfirm = vi.fn(async () => '{"confirmed":true,"urls":["https://en.wikipedia.org/x"]}');
    const { questions } = await generateSourcedQuestions(input(), deps);
    expect(deps.webConfirm).toHaveBeenCalled();
    expect(questions).toEqual([]);
  });

  it('needs a second source for a changeable fact in the explanation alone', async () => {
    const { deps } = fakeDeps({
      write: () => ({
        questions: [
          {
            id: '1',
            ...draft({
              explanation:
                'Ada Example kept the goose for eleven years. She currently holds the record.',
            }),
          },
        ],
      }),
      facts: () => ({
        claims: factReply('supported').claims.map((c) => ({ ...c, quote: GOOSE_QUOTE })),
      }),
    });
    await generateSourcedQuestions(input(), deps);
    expect(deps.webConfirm).toHaveBeenCalledWith(expect.stringContaining('holds the record'));
  });

  it('drops the draft, never passes it, when a check breaks', async () => {
    const { deps } = fakeDeps({
      facts: () => {
        throw new Error('model unavailable');
      },
    });
    const { questions, stats } = await generateSourcedQuestions(input(), deps);
    expect(questions).toEqual([]);
    expect(stats.dropped.error).toBe(3);
  });

  it('never logs a question or an answer', async () => {
    const { deps } = fakeDeps();
    await generateSourcedQuestions(input(), deps);
    const logged = JSON.stringify([
      ...vi.mocked(console.info).mock.calls,
      ...vi.mocked(console.error).mock.calls,
    ]);
    expect(logged).not.toContain('Ada');
    expect(logged).not.toContain('goose');
  });

  it('never logs part of a reply or a request when a step fails', async () => {
    const { deps } = fakeDeps();
    const strong = deps.strong;
    let badRequest = false;
    deps.strong = async (prompt, effort) => {
      if (!prompt.startsWith('Fact-check')) return strong(prompt, effort);
      badRequest = !badRequest;
      if (badRequest) throw Object.assign(new Error('Bad request: Ada Example'), { status: 400 });
      return '{ "claims": Ada Example }';
    };
    await generateSourcedQuestions(input(), deps);
    const errors = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(errors).toContain('reply was not valid JSON');
    expect(errors).toContain('"status":400');
    expect(errors).not.toContain('Ada');
  });

  it('keeps finished questions when planning a top-up fails', async () => {
    let plans = 0;
    const { deps } = fakeDeps();
    const strong = deps.strong;
    deps.strong = async (prompt, effort) => {
      if (prompt.startsWith('Plan a trivia batch') && ++plans > 1)
        throw new Error('model unavailable');
      return strong(prompt, effort);
    };
    const { questions } = await generateSourcedQuestions(input({ count: 2 }), deps);
    expect(plans).toBe(2);
    expect(questions).toHaveLength(1);
  });
});

describe('readFactResult', () => {
  it('ignores "supported" when the quote is not in the sources', () => {
    const reply = {
      claims: [
        factReply().claims[0],
        {
          part: 'answer',
          claim: 'a',
          verdict: 'supported',
          quote: 'An invented quote from nowhere.',
        },
      ],
    };
    expect(readFactResult(JSON.stringify(reply), SOURCE, 0).problems).toHaveLength(1);
  });

  it("fails a reply that skipped the question's own claims", () => {
    const reply = { claims: factReply('supported').claims.slice(1) };
    expect(readFactResult(JSON.stringify(reply), SOURCE, 1).problems).toEqual([
      "The question's own claims were not checked.",
    ]);
  });

  it('treats an explanation sentence the checker skipped as unsupported', () => {
    const reply = { claims: factReply().claims.slice(0, 3) };
    expect(readFactResult(JSON.stringify(reply), SOURCE, 2).unsupportedSentences).toEqual([2]);
  });
});

describe('review helpers', () => {
  it('never passes a verdict other than keep, even with no reason given', () => {
    for (const verdict of ['fix', '', 'maybe']) {
      const raw = JSON.stringify({ reviews: [{ ...goodTaste, id: '1', verdict }] });
      const review = readTasteReviews(raw).get('1');
      expect(review?.verdict).toBe('fix');
      expect(review?.problems).toHaveLength(1);
    }
  });

  it('turns a "keep" with a failed test into a fix', () => {
    const raw = JSON.stringify({ reviews: [{ ...goodTaste, oneAnswer: false }] });
    expect(readTasteReviews(raw).get('1')?.verdict).toBe('fix');
  });

  it('allows a lower knowable score only when asked to', () => {
    const raw = JSON.stringify({ reviews: [{ ...goodTaste, knowable: 2 }] });
    expect(readTasteReviews(raw).get('1')?.verdict).toBe('fix');
    expect(readTasteReviews(raw, 2).get('1')?.verdict).toBe('keep');
  });

  it('shows the reviewer the blind answers', () => {
    const prompt = buildTastePrompt('T', [
      { id: '1', draft: draft(), playerAnswers: ['Someone Else'] },
    ]);
    expect(prompt).toContain('Someone Else');
  });

  it('does not accept Wikipedia as the second source', () => {
    const reply = (url: string) => JSON.stringify({ confirmed: true, urls: [url] });
    expect(readWebConfirm(reply('https://en.wikipedia.org/wiki/X')).confirmed).toBe(false);
    expect(readWebConfirm(reply('https://www.cbc.ca/x')).confirmed).toBe(true);
  });

  it('refuses an overlap reply that skips a comparison', () => {
    const raw = JSON.stringify({ relations: [{ number: 1, relation: 'fine' }] });
    expect(readOverlap(raw, 1)).toEqual([]);
    expect(() => readOverlap(raw, 2)).toThrow();
  });
});

describe('overlapCandidates', () => {
  it('finds giveaways in both directions, explanations included', () => {
    const library = [
      { id: 'same', question: 'Who opened a museum?', answer: 'ada example' },
      { id: 'names-answer', question: 'What did Ada Example keep?', answer: 'A stoat' },
      {
        id: 'in-explanation',
        question: 'Capital?',
        answer: 'Rome',
        explanation: 'Ada Example went.',
      },
      { id: 'we-name-theirs', question: 'Which town has odd museums?', answer: 'Testville' },
      { id: 'unrelated', question: 'What is the capital of Peru?', answer: 'Lima' },
    ];
    const ids = overlapCandidates(draft(), library).map((q) => q.id);
    expect(ids.sort()).toEqual(['in-explanation', 'names-answer', 'same', 'we-name-theirs']);
  });
});

describe('small helpers', () => {
  it('keeps initials and short titles inside their sentence', () => {
    expect(splitSentences('J. K. Rowling wrote it. Dr. Seuss did not! Really?')).toEqual([
      'J. K. Rowling wrote it.',
      'Dr. Seuss did not!',
      'Really?',
    ]);
  });

  it('gives 3-4 Hard per 25 by default and honours a topic mix', () => {
    expect(difficultyMix(25)).toEqual({ Easy: 9, Hard: 4, Medium: 12 });
    expect(difficultyMix(5, { easy: 0, hard: 0.8 })).toEqual({ Easy: 0, Hard: 4, Medium: 1 });
  });

  it('fills the mix with the best drafts, then tops up', () => {
    const item = (difficulty: Draft['difficulty'], score: number) => ({
      draft: draft({ difficulty }),
      score,
    });
    const ready = [item('Easy', 9), item('Easy', 8), item('Easy', 7), item('Hard', 1)];
    const picked = pickMix(ready, 3, { easy: 0.34, hard: 0.34 });
    expect(picked.map((p) => p.score)).toEqual([9, 8, 1]);
  });

  it('drops repeated subtopics from a plan', () => {
    const raw = JSON.stringify({
      subtopics: [{ subtopic: 'A' }, { subtopic: 'a' }, { subtopic: 'B' }],
    });
    expect(parsePlan(raw, 5).map((p) => p.subtopic)).toEqual(['A', 'B']);
  });

  it('passes past reasons to the writer', () => {
    const block = pastReviewBlock([
      { question: 'Q?', action: 'rejected', reasons: ['too_obscure'] },
    ]);
    expect(block).toContain('Too obscure');
    expect(pastReviewBlock([])).toBe('');
  });
});
