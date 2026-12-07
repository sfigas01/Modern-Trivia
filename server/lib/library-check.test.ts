import { describe, expect, it } from 'vitest';
import {
  LIBRARY_CHECK_VERSION,
  checkAnswerShape,
  collectFlags,
  findDuplicateCandidates,
  normalizeText,
  parseLibraryDuplicateVerdict,
  renderSummary,
  type LibraryCheckResults,
  type LibraryQuestion,
} from './library-check';
import type { QuestionEvidence } from './question-evidence';

function q(
  id: string,
  question: string,
  answer: string,
  acceptable: string[] = []
): LibraryQuestion {
  return {
    id,
    question,
    answer,
    acceptableAnswers: acceptable,
    category: 'Sports',
    explanation: null,
    sourceUrl: null,
  };
}

function evidence(overrides: Partial<QuestionEvidence>): QuestionEvidence {
  return {
    version: 'question-evidence-v1',
    decision: 'pass',
    verdict: 'supported',
    holdReasons: [],
    quoteVerified: true,
    quote: 'SECRET QUOTE',
    sourceUrl: 'https://en.wikipedia.org/wiki/Secret_Article',
    articles: [{ title: 'Secret Article', url: 'https://en.wikipedia.org/wiki/Secret_Article' }],
    otherAnswers: [],
    suggestedAcceptedAnswers: [],
    timeSensitive: false,
    reason: 'SECRET REASON',
    checkedAt: '2026-11-29T00:00:00.000Z',
    models: { query: 'q', verdict: 'v' },
    ...overrides,
  };
}

const noVectors = { question: new Map(), questionAndAnswer: new Map() };

describe('checkAnswerShape', () => {
  it('accepts short facts, names and titles', () => {
    expect(checkAnswerShape('Michael Phelps')).toBeNull();
    expect(checkAnswerShape('1967')).toBeNull();
    expect(checkAnswerShape('The Tragically Hip')).toBeNull();
    expect(checkAnswerShape('Prince Edward Island')).toBeNull();
    expect(checkAnswerShape('J.R.R. Tolkien')).toBeNull();
  });

  it('flags explanation-style answers', () => {
    expect(checkAnswerShape('Because the river was frozen solid')).toBe('sentence_answer');
    expect(checkAnswerShape('It was the first of its kind.')).toBe('sentence_answer');
    expect(checkAnswerShape('Water expands; ice floats on top')).toBe('sentence_answer');
  });

  it('flags long answers for a look without calling them sentences', () => {
    expect(checkAnswerShape('Lord of the Rings Return of King')).toBe('long_answer');
  });

  it('flags an empty answer', () => {
    expect(checkAnswerShape('   ')).toBe('sentence_answer');
  });
});

describe('findDuplicateCandidates', () => {
  it('finds the reversed pair from the owner example by text alone', () => {
    const questions = [
      q('1', 'Who holds the record for the most Olympic gold medals?', 'Michael Phelps', [
        'Phelps',
      ]),
      q('2', 'Michael Phelps owns what non-timed Olympic record?', 'Most gold medals'),
      q('3', 'What is the capital of Australia?', 'Canberra'),
    ];
    const pairs = findDuplicateCandidates(questions, noVectors);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ a: '1', b: '2' });
    expect(pairs[0].reasons).toContain('answer_in_other_question');
  });

  it('finds pairs with the same answer', () => {
    const pairs = findDuplicateCandidates(
      [
        q('a', 'Which country hosts the Calgary Stampede?', 'Canada'),
        q('b', 'Poutine comes from which country?', 'Canada'),
      ],
      noVectors
    );
    expect(pairs[0].reasons).toContain('same_answer');
  });

  it('ignores short answers when matching inside other questions', () => {
    const pairs = findDuplicateCandidates(
      [q('a', 'What element has the symbol O?', 'O2'), q('b', 'Is O2 or CO2 exhaled more?', 'CO2')],
      noVectors
    );
    expect(pairs).toHaveLength(0);
  });

  it('uses both embeddings and keeps the highest score', () => {
    const questions = [q('a', 'First question?', 'Alpha'), q('b', 'Second question?', 'Beta')];
    const vectors = {
      question: new Map([
        ['a', [1, 0]],
        ['b', [0, 1]],
      ]),
      questionAndAnswer: new Map([
        ['a', [1, 0]],
        ['b', [1, 0.1]],
      ]),
    };
    const pairs = findDuplicateCandidates(questions, vectors);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].reasons).toEqual(['similar_question_and_answer']);
    expect(pairs[0].score).toBeGreaterThan(0.99);
  });

  it('orders the pair ids so each pair appears once', () => {
    const pairs = findDuplicateCandidates(
      [q('z', 'Q one?', 'Toronto Maple Leafs'), q('m', 'Q two?', 'Toronto Maple Leafs')],
      noVectors
    );
    expect(pairs).toEqual([expect.objectContaining({ a: 'm', b: 'z' })]);
  });
});

describe('normalizeText', () => {
  it('drops accents, punctuation and articles', () => {
    expect(normalizeText('The Café, a Montréal Icon!')).toBe('cafe montreal icon');
  });
});

describe('parseLibraryDuplicateVerdict', () => {
  it('returns only the verdict', () => {
    expect(
      parseLibraryDuplicateVerdict('{"assessment":"names an answer","verdict":"same_fact"}')
    ).toBe('same_fact');
  });

  it('rejects malformed output instead of guessing distinct', () => {
    expect(() => parseLibraryDuplicateVerdict('{"verdict":"duplicate"}')).toThrow();
    expect(() => parseLibraryDuplicateVerdict('not json')).toThrow();
  });
});

function results(): LibraryCheckResults {
  return {
    version: LIBRARY_CHECK_VERSION,
    runId: 'test-run',
    createdAt: '2026-11-29T00:00:00.000Z',
    totalQuestions: 4,
    questionIds: ['q1', 'q2', 'q3', 'q4'],
    evidence: {
      q1: evidence({}),
      q2: evidence({ decision: 'fail', verdict: 'contradicted' }),
      q3: evidence({
        decision: 'hold',
        holdReasons: ['time_sensitive'],
        otherAnswers: ['SECRET OTHER'],
      }),
    },
    answerShape: { q1: 'long_answer' },
    duplicates: {
      status: 'complete',
      candidates: 2,
      pairs: [
        { a: 'q1', b: 'q4', reasons: ['same_answer'], score: 0, verdict: 'same_fact' },
        { a: 'q2', b: 'q3', reasons: ['same_answer'], score: 0, verdict: 'distinct' },
      ],
    },
    costUsd: 1.234,
  };
}

describe('collectFlags', () => {
  it('lists every flag per question in library order', () => {
    expect(collectFlags(results())).toEqual([
      { id: 'q1', kinds: ['answer_shape', 'duplicate'] },
      { id: 'q2', kinds: ['evidence_fail'] },
      { id: 'q3', kinds: ['evidence_hold', 'other_answers'] },
      { id: 'q4', kinds: ['evidence_missing', 'duplicate'] },
    ]);
  });

  it('treats an unresolved pair as flagged, not distinct', () => {
    const r = results();
    r.duplicates.pairs[1].verdict = null;
    expect(collectFlags(r).find((f) => f.id === 'q2')?.kinds).toContain('duplicate');
  });
});

describe('renderSummary', () => {
  it('reports counts', () => {
    const summary = renderSummary(results());
    expect(summary).toContain('Questions checked: 4');
    expect(summary).toContain('Questions with at least one flag: 4');
    expect(summary).toContain('Fail: 1');
    expect(summary).toContain('Not checked: 1');
    expect(summary).toContain('hold reason `time_sensitive`: 1');
    expect(summary).toContain('Same fact: 1');
    expect(summary).toContain('$1.23');
  });

  it('never includes quotes, sources, other answers or reasons', () => {
    const summary = renderSummary(results());
    expect(summary).not.toMatch(/SECRET/);
    expect(summary).not.toContain('wikipedia.org');
  });
});
