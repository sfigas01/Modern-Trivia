import { describe, expect, it, vi } from 'vitest';
import type { EvidenceDeps } from './question-evidence';
import { gateStagingQuestions } from './staging-evidence';

// Synthetic, made-up facts only. No network or paid calls: every dependency is faked.
const ARTICLE_TEXT =
  'Zorbleton is a fictional town. The Zorbleton bridge was built from glass in 1850. ' +
  'It is not made of copper.';

function question(id: string, prompt: string, answer: string) {
  return {
    id,
    question: prompt,
    answer,
    acceptableAnswers: [],
    explanation: null,
    sourceUrl: null,
    aiAnalysis: { qaFindings: [], factCheck: { verdict: 'pass', confidence: 90, reason: 'ok' } },
  };
}

/** Fake deps whose verdict depends on which answer the prompt is about. */
function fakeDeps(verdicts: Record<string, object>): EvidenceDeps {
  return {
    proposeQueries: vi.fn(async () => JSON.stringify({ queries: ['Zorbleton bridge'] })),
    searchTitles: vi.fn(async () => ['Zorbleton']),
    fetchArticle: vi.fn(async () => ({
      title: 'Zorbleton',
      url: 'https://en.wikipedia.org/wiki/Zorbleton',
      text: ARTICLE_TEXT,
    })),
    judgeEvidence: vi.fn(async (prompt: string) => {
      const key = Object.keys(verdicts).find((answer) => prompt.includes(`"${answer}"`));
      return JSON.stringify(key ? verdicts[key] : { verdict: 'not_found', quote: '', url: '' });
    }),
    now: () => new Date('2026-11-29T00:00:00Z'),
    models: { query: 'fake-query', verdict: 'fake-verdict' },
  };
}

const supported = {
  verdict: 'supported',
  quote: 'The Zorbleton bridge was built from glass in 1850.',
  url: 'https://en.wikipedia.org/wiki/Zorbleton',
  otherAnswers: [],
  reason: 'The article says glass.',
};
const contradicted = {
  verdict: 'contradicted',
  quote: 'It is not made of copper.',
  url: 'https://en.wikipedia.org/wiki/Zorbleton',
  otherAnswers: [],
  reason: 'The article says it is not copper.',
};

describe('gateStagingQuestions (STE-308)', () => {
  it('stages pass and hold with evidence, drops fail, and keeps input order', async () => {
    const deps = fakeDeps({ Glass: supported, Copper: contradicted });
    const result = await gateStagingQuestions(
      [
        question('q-pass', 'What was the Zorbleton bridge built from?', 'Glass'),
        question('q-fail', 'Which metal is the Zorbleton bridge made of?', 'Copper'),
        question('q-hold', 'Who designed the Zorbleton bridge?', 'Nobody'),
      ],
      'Zorbleton',
      deps
    );

    expect(result.staged.map((q) => q.id)).toEqual(['q-pass', 'q-hold']);
    expect(result.passed).toBe(1);
    expect(result.failed).toEqual([{ id: 'q-fail', verdict: 'contradicted', quoteVerified: true }]);
    expect(result.held).toEqual([{ id: 'q-hold', holdReasons: ['no_supporting_quote'] }]);

    const [passed, held] = result.staged;
    expect(passed.aiAnalysis.evidence.decision).toBe('pass');
    expect(passed.aiAnalysis.evidence.quote).toBe(supported.quote);
    expect(held.aiAnalysis.evidence.decision).toBe('hold');
    // Existing Guardian analysis is kept alongside the evidence.
    expect(passed.aiAnalysis.factCheck).toEqual({ verdict: 'pass', confidence: 90, reason: 'ok' });
  });

  it('holds (never passes) a question whose check breaks', async () => {
    const deps = fakeDeps({});
    deps.judgeEvidence = vi.fn(async () => {
      throw new Error('model unavailable');
    });
    const result = await gateStagingQuestions(
      [question('q-1', 'What was the Zorbleton bridge built from?', 'Glass')],
      'Zorbleton',
      deps
    );
    expect(result.passed).toBe(0);
    expect(result.held).toEqual([{ id: 'q-1', holdReasons: ['check_failed'] }]);
    expect(result.staged).toHaveLength(1);
  });

  it('makes no calls for an empty batch', async () => {
    const deps = fakeDeps({});
    const result = await gateStagingQuestions([], 'Zorbleton', deps);
    expect(result).toEqual({ staged: [], passed: 0, held: [], failed: [] });
    expect(deps.proposeQueries).not.toHaveBeenCalled();
  });

  it('summaries for logs carry no answer, quote or source', async () => {
    const deps = fakeDeps({ Glass: supported, Copper: contradicted });
    const result = await gateStagingQuestions(
      [
        question('q-fail', 'Which metal is the Zorbleton bridge made of?', 'Copper'),
        question('q-hold', 'Who designed the Zorbleton bridge?', 'Nobody'),
      ],
      'Zorbleton',
      deps
    );
    const logged = JSON.stringify({ failed: result.failed, held: result.held });
    expect(logged).not.toMatch(/Copper|Nobody|copper|wikipedia\.org/);
  });
});
