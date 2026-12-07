import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  HOLD_REASON_TEXT,
  buildEvidenceVerdictPrompt,
  checkQuestionEvidence,
  checkQuestionsEvidence,
  cleanWikipediaExtract,
  createEvidenceDeps,
  createWikipediaClient,
  decideEvidence,
  isTimeSensitive,
  parseEvidenceQueries,
  parseEvidenceVerdict,
  selectPassages,
  unacceptedOtherAnswers,
  wikipediaTitleFromUrl,
  type EvidenceClaim,
  type EvidenceDeps,
  type ParsedEvidenceVerdict,
} from './question-evidence';

const TODAY = new Date('2026-11-29T00:00:00Z');

const claim: EvidenceClaim = {
  question: 'Which Hawaiian volcano is the largest active volcano on Earth by volume?',
  answer: 'Mauna Loa',
  acceptableAnswers: [],
  explanation: 'Mauna Loa is the largest active volcano.',
  sourceUrl: 'https://en.wikipedia.org/wiki/Mauna_Loa',
};

const stableClaim: EvidenceClaim = {
  question: 'Which artifact helped scholars decode Egyptian hieroglyphs?',
  answer: 'Rosetta Stone',
  acceptableAnswers: ['The Rosetta Stone'],
};

const ARTICLE = [
  'The Rosetta Stone is a stele of granodiorite inscribed with three versions of a decree issued in 196 BC.',
  'It was the key to deciphering Egyptian hieroglyphs, a script that had been unreadable for centuries.',
  'The stone is on public display at the British Museum in London, where it has been since 1802.',
].join('\n');

function fakeDeps(overrides: Partial<EvidenceDeps> = {}): EvidenceDeps {
  return {
    proposeQueries: async () => JSON.stringify({ queries: ['Rosetta Stone'] }),
    judgeEvidence: async () =>
      JSON.stringify({
        verdict: 'supported',
        quote:
          'It was the key to deciphering Egyptian hieroglyphs, a script that had been unreadable for centuries.',
        url: 'https://en.wikipedia.org/wiki/Rosetta_Stone',
        other_answers: [],
        reason: 'The article names it as the key.',
      }),
    searchTitles: async () => ['Rosetta Stone'],
    fetchArticle: async (title) => ({
      title,
      url: `https://en.wikipedia.org/wiki/${title.replace(/ /g, '_')}`,
      text: ARTICLE,
    }),
    now: () => TODAY,
    models: { query: 'gpt-5.4-mini', verdict: 'gpt-6.1-sol' },
    ...overrides,
  };
}

describe('helpers', () => {
  it('reads Wikipedia titles from article URLs only', () => {
    expect(wikipediaTitleFromUrl('https://en.wikipedia.org/wiki/Mauna_Loa')).toBe('Mauna Loa');
    expect(wikipediaTitleFromUrl('https://en.m.wikipedia.org/wiki/Caf%C3%A9#History')).toBe('Café');
    expect(wikipediaTitleFromUrl('https://www.britannica.com/place/Mauna-Loa')).toBeNull();
    expect(wikipediaTitleFromUrl(null)).toBeNull();
  });

  it('drops reference sections from article text', () => {
    expect(cleanWikipediaExtract('Body text here.\n\n== References ==\nRef', 100)).toBe(
      'Body text here.'
    );
  });

  it('keeps passages related to the claim', () => {
    const passages = selectPassages(ARTICLE, stableClaim, 1_000);
    expect(passages).toContain('key to deciphering');
    expect(
      selectPassages(
        'Nothing relevant at all in this long paragraph of filler text.',
        stableClaim,
        1_000
      )
    ).toBe('');
  });

  it('caps search queries', () => {
    expect(parseEvidenceQueries(JSON.stringify({ queries: ['a', 'b', 'c'] }))).toEqual(['a', 'b']);
    expect(parseEvidenceQueries('nope')).toEqual([]);
  });

  it('asks the verdict model to judge only from the passages and quote exactly', () => {
    const prompt = buildEvidenceVerdictPrompt('Egypt', stableClaim, []);
    expect(prompt).toContain('ONLY against the Wikipedia passages');
    expect(prompt).toContain('(no passages were found)');
  });
});

describe('quote verification (the core guard)', () => {
  const passages = selectPassages(ARTICLE, stableClaim, 1_000);

  it('passes only with a quote that is really in the passages', () => {
    const ok = parseEvidenceVerdict(
      JSON.stringify({
        verdict: 'supported',
        quote:
          'It was the key to deciphering Egyptian hieroglyphs, a script that had been unreadable for centuries.',
      }),
      passages
    );
    expect(ok).toMatchObject({ quoteVerified: true, decision: 'pass' });
    const invented = parseEvidenceVerdict(
      JSON.stringify({
        verdict: 'supported',
        quote: 'The Rosetta Stone was found in Canada in 1950.',
      }),
      passages
    );
    expect(invented).toMatchObject({ quoteVerified: false, decision: 'hold' });
  });

  it('rejects only with a verified contradicting quote, and tolerates curly quotes and spacing', () => {
    const text = "Its name means 'Long Mountain'   in Hawaiian.";
    expect(
      parseEvidenceVerdict(
        JSON.stringify({
          verdict: 'contradicted',
          quote: 'Its name means ‘Long Mountain’ in Hawaiian.',
        }),
        text
      ).decision
    ).toBe('fail');
    expect(
      parseEvidenceVerdict(JSON.stringify({ verdict: 'contradicted', quote: '' }), text).decision
    ).toBe('hold');
    expect(parseEvidenceVerdict('not json', text).decision).toBe('hold');
  });
});

describe('policy', () => {
  const supported: ParsedEvidenceVerdict = {
    verdict: 'supported',
    quote: 'x'.repeat(20),
    url: '',
    quoteVerified: true,
    otherAnswers: [],
    reason: '',
    decision: 'pass',
  };

  it('flags records, superlatives, "current", "first to", upcoming releases and recent years', () => {
    expect(
      isTimeSensitive(
        {
          question: 'Who holds the NHL record for career goals?',
          answer: 'Ovechkin',
          acceptableAnswers: [],
        },
        TODAY
      )
    ).toBe(true);
    expect(
      isTimeSensitive(
        {
          question: 'Who was the first Canadian to live aboard the ISS?',
          answer: 'Thirsk',
          acceptableAnswers: [],
        },
        TODAY
      )
    ).toBe(true);
    expect(
      isTimeSensitive(
        { question: 'Which film is scheduled for release?', answer: 'X', acceptableAnswers: [] },
        TODAY
      )
    ).toBe(true);
    expect(
      isTimeSensitive(
        { question: 'Which album came out in 2025?', answer: 'X', acceptableAnswers: [] },
        TODAY
      )
    ).toBe(true);
    expect(
      isTimeSensitive(
        { question: 'Which album came out in 1997?', answer: 'X', acceptableAnswers: [] },
        TODAY
      )
    ).toBe(false);
    expect(isTimeSensitive(stableClaim, TODAY)).toBe(false);
  });

  it('holds a supported but time-sensitive claim unless the setting is off', () => {
    expect(decideEvidence(claim, supported, { today: TODAY, articlesFound: 1 })).toMatchObject({
      decision: 'hold',
      holdReasons: ['time_sensitive'],
    });
    expect(
      decideEvidence(claim, supported, { today: TODAY, articlesFound: 1, holdTimeSensitive: false })
        .decision
    ).toBe('pass');
  });

  it('always fails a verified contradiction, even when time-sensitive', () => {
    expect(
      decideEvidence(
        claim,
        { ...supported, verdict: 'contradicted', decision: 'fail' },
        { today: TODAY, articlesFound: 1 }
      ).decision
    ).toBe('fail');
  });

  it('names a non-spoiler reason for each hold', () => {
    expect(
      decideEvidence(
        stableClaim,
        { ...supported, decision: 'hold', verdict: 'not_found', quoteVerified: false },
        { today: TODAY, articlesFound: 0 }
      ).holdReasons
    ).toEqual(['no_articles_found']);
    expect(
      decideEvidence(
        stableClaim,
        { ...supported, decision: 'hold', quoteVerified: false },
        { today: TODAY, articlesFound: 2 }
      ).holdReasons
    ).toEqual(['quote_not_in_article']);
    expect(
      decideEvidence(
        stableClaim,
        { ...supported, decision: 'hold', verdict: 'not_found', quoteVerified: false },
        { today: TODAY, articlesFound: 2 }
      ).holdReasons
    ).toEqual(['no_supporting_quote']);
    for (const text of Object.values(HOLD_REASON_TEXT)) expect(text).not.toMatch(/Rosetta|Mauna/);
  });

  it('does not hold for alternative spellings, but suggests the ones not yet accepted', () => {
    expect(
      decideEvidence(
        stableClaim,
        { ...supported, otherAnswers: ['Rosetta stone', 'Stela of Rosetta'] },
        { today: TODAY, articlesFound: 1 }
      ).decision
    ).toBe('pass');
    expect(
      unacceptedOtherAnswers(stableClaim, ['the rosetta stone', 'Stela of Rosetta', ''])
    ).toEqual(['Stela of Rosetta']);
  });
});

describe('checkQuestionEvidence', () => {
  it('passes a stable claim with a verified quote and stores the evidence', async () => {
    const result = await checkQuestionEvidence(stableClaim, 'Ancient Egypt', fakeDeps());
    expect(result).toMatchObject({
      version: 'question-evidence-v1',
      decision: 'pass',
      verdict: 'supported',
      quoteVerified: true,
      holdReasons: [],
      timeSensitive: false,
      articles: [{ title: 'Rosetta Stone', url: 'https://en.wikipedia.org/wiki/Rosetta_Stone' }],
      models: { query: 'gpt-5.4-mini', verdict: 'gpt-6.1-sol' },
      checkedAt: TODAY.toISOString(),
    });
  });

  it("looks up the generator's own Wikipedia source first", async () => {
    const fetchArticle = vi.fn(fakeDeps().fetchArticle);
    await checkQuestionEvidence(
      { ...stableClaim, sourceUrl: 'https://en.wikipedia.org/wiki/Hieroglyphs' },
      'Ancient Egypt',
      fakeDeps({ fetchArticle })
    );
    expect(fetchArticle.mock.calls[0][0]).toBe('Hieroglyphs');
  });

  it('holds when the verdict quotes text that is not in the article', async () => {
    const result = await checkQuestionEvidence(
      stableClaim,
      'Ancient Egypt',
      fakeDeps({
        judgeEvidence: async () =>
          JSON.stringify({
            verdict: 'supported',
            quote: 'An invented sentence that is not there.',
          }),
      })
    );
    expect(result).toMatchObject({ decision: 'hold', holdReasons: ['quote_not_in_article'] });
  });

  it('never passes when a lookup or model call fails', async () => {
    const result = await checkQuestionEvidence(
      stableClaim,
      'Ancient Egypt',
      fakeDeps({
        searchTitles: async () => {
          throw new Error('Wikipedia kept rate-limiting the request');
        },
      })
    );
    expect(result).toMatchObject({ decision: 'hold', holdReasons: ['check_failed'] });
    expect(result.reason).toContain('rate-limiting');
  });

  it('holds with no_articles_found when nothing relevant comes back', async () => {
    const result = await checkQuestionEvidence(
      { ...stableClaim, sourceUrl: null },
      'Ancient Egypt',
      fakeDeps({
        fetchArticle: async () => null,
        judgeEvidence: async () => JSON.stringify({ verdict: 'not_found', quote: '' }),
      })
    );
    expect(result).toMatchObject({ decision: 'hold', holdReasons: ['no_articles_found'] });
  });
});

describe('checkQuestionsEvidence', () => {
  it('keeps input order and never runs more checks at once than the limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const deps = fakeDeps({
      proposeQueries: async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return JSON.stringify({ queries: [] });
      },
      judgeEvidence: async (prompt) =>
        JSON.stringify({
          verdict: 'not_found',
          quote: '',
          reason: prompt.includes('Q-7') ? 'seven' : 'other',
        }),
    });
    const items = Array.from({ length: 10 }, (_, i) => ({
      claim: { question: `Q-${i}?`, answer: `A${i}`, acceptableAnswers: [] },
      theme: 'T',
    }));
    const results = await checkQuestionsEvidence(items, deps, { concurrency: 3 });
    expect(results).toHaveLength(10);
    expect(results[7].reason).toBe('seven');
    expect(peak).toBeLessThanOrEqual(3);
  });
});

describe('createWikipediaClient', () => {
  function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), { status, headers });
  }

  it('retries a 429 after Retry-After, sends a User-Agent, and parses search results', async () => {
    const sleep = vi.fn(async () => undefined);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, 429, { 'retry-after': '2' }))
      .mockResolvedValueOnce(
        jsonResponse({ query: { search: [{ title: 'Mauna Loa' }, { title: 42 }] } })
      );
    const client = createWikipediaClient({
      fetch: fetchMock as unknown as typeof fetch,
      sleep,
      minIntervalMs: 0,
    });
    expect(await client.searchTitles('Mauna Loa', 2)).toEqual(['Mauna Loa']);
    expect(sleep).toHaveBeenCalledWith(2_000);
    expect(fetchMock.mock.calls[0][1].headers['User-Agent']).toMatch(/modern-trivia/);
  });

  it('gives up after repeated rate limiting instead of looping', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({}, 429));
    const client = createWikipediaClient({
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => undefined,
      minIntervalMs: 0,
      maxAttempts: 3,
    });
    await expect(client.searchTitles('x', 1)).rejects.toThrow('rate-limiting');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('returns null for a missing article and cleans an existing one', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ query: { pages: [{ missing: true }] } }))
      .mockResolvedValueOnce(
        jsonResponse({
          query: {
            pages: [
              {
                title: 'Mauna Loa',
                fullurl: 'https://en.wikipedia.org/wiki/Mauna_Loa',
                extract: 'Body.\n\n== References ==\nRef',
              },
            ],
          },
        })
      );
    const client = createWikipediaClient({
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => undefined,
      minIntervalMs: 0,
    });
    expect(await client.fetchArticle('Nope')).toBeNull();
    expect(await client.fetchArticle('Mauna Loa')).toEqual({
      title: 'Mauna Loa',
      url: 'https://en.wikipedia.org/wiki/Mauna_Loa',
      text: 'Body.',
    });
  });
});

describe('createWikipediaClient access token (STE-325)', () => {
  const searchBody = JSON.stringify({ query: { search: [{ title: 'Mauna Loa' }] } });
  const makeClient = (accessToken?: string) => {
    const fetchMock = vi.fn(async () => new Response(searchBody, { status: 200 }));
    const client = createWikipediaClient({
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => undefined,
      minIntervalMs: 0,
      ...(accessToken === undefined ? {} : { accessToken }),
    });
    const headers = async () => {
      await client.searchTitles('Mauna Loa', 1);
      const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
      return calls[0][1].headers as Record<string, string>;
    };
    return headers;
  };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('sends the token from WIKIMEDIA_ACCESS_TOKEN as a Bearer header', async () => {
    vi.stubEnv('WIKIMEDIA_ACCESS_TOKEN', 'fake-test-token');
    const headers = await makeClient()();
    expect(headers.Authorization).toBe('Bearer fake-test-token');
    expect(headers['User-Agent']).toMatch(/modern-trivia/);
  });

  it('sends no Authorization header when the variable is unset', async () => {
    vi.stubEnv('WIKIMEDIA_ACCESS_TOKEN', undefined);
    const headers = await makeClient()();
    expect(headers).not.toHaveProperty('Authorization');
    expect(headers['User-Agent']).toMatch(/modern-trivia/);
  });

  it('treats an empty or blank variable as unset', async () => {
    vi.stubEnv('WIKIMEDIA_ACCESS_TOKEN', '   ');
    expect(await makeClient()()).not.toHaveProperty('Authorization');
  });

  it('prefers an explicit accessToken option over the environment', async () => {
    vi.stubEnv('WIKIMEDIA_ACCESS_TOKEN', 'fake-env-token');
    expect((await makeClient('fake-option-token')()).Authorization).toBe(
      'Bearer fake-option-token'
    );
  });
});

describe('createEvidenceDeps', () => {
  it('sends the query prompt to chat completions and the verdict prompt to the Responses API', async () => {
    const chat = vi.fn(async () => ({ choices: [{ message: { content: '{"queries":[]}' } }] }));
    const responses = vi.fn(async () => ({ output_text: '{"verdict":"not_found"}' }));
    const deps = createEvidenceDeps({
      openai: { chat: { completions: { create: chat } }, responses: { create: responses } },
      queryConfig: { model: 'gpt-5.4-mini', reasoning_effort: 'none' },
      verdictModel: 'gpt-6.1-sol',
      wikipedia: { searchTitles: async () => [], fetchArticle: async () => null },
      now: () => TODAY,
    });
    expect(await deps.proposeQueries('Q')).toBe('{"queries":[]}');
    expect(await deps.judgeEvidence('V')).toBe('{"verdict":"not_found"}');
    expect(chat.mock.calls[0][0]).toMatchObject({
      model: 'gpt-5.4-mini',
      response_format: { type: 'json_object' },
    });
    expect(responses.mock.calls[0][0]).toMatchObject({
      model: 'gpt-6.1-sol',
      reasoning: { effort: 'low' },
    });
    expect(deps.models).toEqual({ query: 'gpt-5.4-mini', verdict: 'gpt-6.1-sol' });
  });
});
