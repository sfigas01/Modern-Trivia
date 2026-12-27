import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FactCheckReport, FactCheckVerdict } from './verifier';

const mockCreate = vi.hoisted(() => vi.fn());
const mockAuditQuestionQuality = vi.hoisted(() => vi.fn());
const mockBatchFactCheck = vi.hoisted(() => vi.fn());

vi.mock('openai', () => ({
  default: class MockOpenAI {
    chat = { completions: { create: mockCreate } };
  },
}));

// question-quality-audit and verifier are exercised by their own test suites — mocked here so
// these tests isolate guardian.ts's own coverage-planning and prompt-wiring logic.
vi.mock('./question-quality-audit', () => ({
  auditQuestionQuality: mockAuditQuestionQuality,
}));

vi.mock('./verifier', () => ({
  batchFactCheck: mockBatchFactCheck,
}));

import {
  computeStrategyQuotas,
  fallbackCoveragePlan,
  generateQuestions,
  parseThemeBreakdown,
  STRATEGY_PILLAR_TARGETS,
  strategyScopeOf,
} from './guardian';

function passingFactCheck(ids: string[]): FactCheckReport {
  const results: FactCheckVerdict[] = ids.map((id) => ({
    questionId: id,
    verdict: 'pass',
    coherence: 'pass',
    obviousness: 'pass',
    confidence: 90,
    reason: 'Looks good.',
  }));
  return { totalChecked: ids.length, results };
}

function coveragePlanResponse(cells: { subtopic: string; angle: string }[]) {
  return { choices: [{ message: { content: JSON.stringify({ cells }) } }] };
}

function generationResponse(questions: Array<{ id: string; question: string; answer: string }>) {
  return {
    choices: [
      {
        message: {
          content: JSON.stringify({
            questions: questions.map((q) => ({
              id: q.id,
              category: 'Sports',
              difficulty: 'Medium',
              question: q.question,
              answer: q.answer,
              acceptableAnswers: [],
              explanation: `${q.answer} is correct.`,
              pillar: 'GlobalEh',
              tags: ['Global', 'GlobalEh', 'Sports'],
              sourceUrl: 'https://example.com/source',
              sourceName: 'Example Source',
              status: 'pending',
            })),
          }),
        },
      },
    ],
  };
}

beforeEach(() => {
  mockCreate.mockReset();
  mockAuditQuestionQuality.mockReset();
  mockBatchFactCheck.mockReset();
  mockAuditQuestionQuality.mockReturnValue({
    generatedAt: new Date().toISOString(),
    totalQuestions: 0,
    totalFindings: 0,
    flaggedQuestionCount: 0,
    findingsBySeverity: { high: 0, medium: 0, low: 0 },
    findingsByRule: {},
    findings: [],
  });
});

describe('generateQuestions — coverage planning', () => {
  it('plans a coverage cell per requested question and assigns them in the generation prompt', async () => {
    mockCreate
      .mockResolvedValueOnce(
        coveragePlanResponse([
          { subtopic: '1972 Summit Series', angle: 'origin' },
          { subtopic: 'Wayne Gretzky', angle: 'record' },
        ])
      )
      .mockResolvedValueOnce(
        generationResponse([
          { id: 'q1', question: 'What year did the Summit Series happen?', answer: '1972' },
          { id: 'q2', question: "What is Gretzky's goal record?", answer: '894' },
        ])
      );
    mockBatchFactCheck.mockResolvedValue(passingFactCheck(['q1', 'q2']));

    const result = await generateQuestions('Hockey', 2, 'GlobalEh', []);

    expect(result).toHaveLength(2);
    expect(mockCreate).toHaveBeenCalledTimes(2);

    const planPrompt = mockCreate.mock.calls[0][0].messages[1].content as string;
    expect(planPrompt).toContain('Plan coverage');
    expect(planPrompt).toContain('who, what, when, where, record, origin, connection');

    const generationPrompt = mockCreate.mock.calls[1][0].messages[1].content as string;
    expect(generationPrompt).toContain('1972 Summit Series');
    expect(generationPrompt).toContain('origin');
    expect(generationPrompt).toContain('Wayne Gretzky');
    expect(generationPrompt).toContain('record');
    expect(generationPrompt).toContain('Coverage plan');
  });

  it('diffs the coverage plan against existing examples for the topic', async () => {
    mockCreate
      .mockResolvedValueOnce(coveragePlanResponse([{ subtopic: 'Sidney Crosby', angle: 'who' }]))
      .mockResolvedValueOnce(
        generationResponse([{ id: 'q1', question: 'Who is Sidney Crosby?', answer: 'A player' }])
      );
    mockBatchFactCheck.mockResolvedValue(passingFactCheck(['q1']));

    await generateQuestions('Hockey', 1, 'GlobalEh', [
      { question: 'Who scored the most NHL goals?', answer: 'Wayne Gretzky' },
    ]);

    const planPrompt = mockCreate.mock.calls[0][0].messages[1].content as string;
    expect(planPrompt).toContain('Who scored the most NHL goals?');
    expect(planPrompt).toContain('do not repeat their subtopic + angle combination');
  });

  it('falls back to angle rotation when coverage planning fails, and still generates the batch', async () => {
    mockCreate
      .mockRejectedValueOnce(new Error('planning boom'))
      .mockResolvedValueOnce(
        generationResponse([{ id: 'q1', question: 'A hockey question?', answer: 'An answer' }])
      );
    mockBatchFactCheck.mockResolvedValue(passingFactCheck(['q1']));

    const result = await generateQuestions('Hockey', 1, 'GlobalEh', []);

    expect(result).toHaveLength(1);
    const generationPrompt = mockCreate.mock.calls[1][0].messages[1].content as string;
    // Fallback plan uses the topic itself as the subtopic with a rotating angle.
    expect(generationPrompt).toContain('Subtopic: "Hockey"');
  });

  it('falls back to angle rotation when the plan returns no usable cells', async () => {
    mockCreate
      .mockResolvedValueOnce(coveragePlanResponse([]))
      .mockResolvedValueOnce(
        generationResponse([{ id: 'q1', question: 'A hockey question?', answer: 'An answer' }])
      );
    mockBatchFactCheck.mockResolvedValue(passingFactCheck(['q1']));

    const result = await generateQuestions('Hockey', 1, 'GlobalEh', []);

    expect(result).toHaveLength(1);
    const generationPrompt = mockCreate.mock.calls[1][0].messages[1].content as string;
    expect(generationPrompt).toContain('Subtopic: "Hockey"');
  });

  it('never repeats an identical cell in the fallback plan, even past a full angle cycle', () => {
    // 20 is the largest batch size the staging-generate schema allows; 7 angles means the naive
    // modulo rotation would otherwise repeat cell 0 at cell 7 and cell 14 verbatim.
    const cells = fallbackCoveragePlan('Hockey', 20);
    const serialized = cells.map((c) => `${c.subtopic}|${c.angle}`);
    expect(new Set(serialized).size).toBe(serialized.length);
  });

  it('tops up a short coverage plan with fallback cells rather than under-generating', async () => {
    mockCreate
      .mockResolvedValueOnce(coveragePlanResponse([{ subtopic: 'Sidney Crosby', angle: 'who' }]))
      .mockResolvedValueOnce(
        generationResponse([
          { id: 'q1', question: 'Q1?', answer: 'A1' },
          { id: 'q2', question: 'Q2?', answer: 'A2' },
        ])
      );
    mockBatchFactCheck.mockResolvedValue(passingFactCheck(['q1', 'q2']));

    const result = await generateQuestions('Hockey', 2, 'GlobalEh', []);

    expect(result).toHaveLength(2);
    const generationPrompt = mockCreate.mock.calls[1][0].messages[1].content as string;
    expect(generationPrompt).toContain('Sidney Crosby');
    expect(generationPrompt).toContain('Subtopic: "Hockey"'); // padded fallback cell
  });
});

describe('generateQuestions — obviousness guardrail (STE-247)', () => {
  it('runs the STE-247 obviousness check on the full batch and repairs a batch obviousness failure', async () => {
    mockCreate
      .mockResolvedValueOnce(coveragePlanResponse([{ subtopic: 'Maple Leafs', angle: 'who' }]))
      .mockResolvedValueOnce(
        generationResponse([
          { id: 'q1', question: 'Which NHL team is known as the Maple Leafs?', answer: 'Toronto' },
        ])
      )
      // Repair call — repairQuestion expects a single question object, not the batch envelope.
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: JSON.stringify({
                id: 'q1-repaired',
                category: 'Sports',
                difficulty: 'Medium',
                question: 'In what year did the Maple Leafs last win the Stanley Cup?',
                answer: '1967',
                acceptableAnswers: [],
                explanation: '1967 is correct.',
                pillar: 'GlobalEh',
                tags: ['Global', 'GlobalEh', 'Sports'],
                sourceUrl: 'https://example.com/source',
                sourceName: 'Example Source',
                status: 'pending',
              }),
            },
          },
        ],
      });

    mockBatchFactCheck
      .mockResolvedValueOnce({
        totalChecked: 1,
        results: [
          {
            questionId: 'q1',
            verdict: 'fail',
            coherence: 'pass',
            obviousness: 'fail',
            confidence: 90,
            reason: 'The nickname hands over the answer.',
          },
        ],
      })
      .mockResolvedValueOnce(passingFactCheck(['q1-repaired']));

    const result = await generateQuestions('Hockey', 1, 'GlobalEh', []);

    expect(mockBatchFactCheck).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(1);
    expect(result[0].question).toBe('In what year did the Maple Leafs last win the Stanley Cup?');
  });
});

describe('generateQuestions — optional style guide (STE-304)', () => {
  const STYLE_GUIDE = 'STYLE GUIDE MARKER: answers are 1-5 words.';

  function mockOneQuestionThatNeedsRepair() {
    mockCreate
      .mockResolvedValueOnce(coveragePlanResponse([{ subtopic: 'Volcanoes', angle: 'what' }]))
      .mockResolvedValueOnce(
        generationResponse([
          { id: 'q1', question: 'What is a shield volcano?', answer: 'A volcano' },
        ])
      )
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: JSON.stringify({
                id: 'q1-repaired',
                category: 'Science & Nature',
                difficulty: 'Medium',
                question: 'Which Hawaiian volcano is the largest active shield volcano?',
                answer: 'Mauna Loa',
                acceptableAnswers: [],
                explanation: 'Mauna Loa is a shield volcano.',
                pillar: 'GlobalEh',
                tags: ['Global', 'GlobalEh', 'Science & Nature'],
                sourceUrl: 'https://example.com/source',
                sourceName: 'Example Source',
                status: 'pending',
              }),
            },
          },
        ],
      });
    mockBatchFactCheck
      .mockResolvedValueOnce({
        totalChecked: 1,
        results: [
          {
            questionId: 'q1',
            verdict: 'fail',
            coherence: 'fail',
            obviousness: 'pass',
            confidence: 80,
            reason: 'Answer is too vague.',
          },
        ],
      })
      .mockResolvedValueOnce(passingFactCheck(['q1-repaired']));
  }

  it('leaves the generation and repair prompts unchanged when no style guide is passed', async () => {
    mockOneQuestionThatNeedsRepair();
    await generateQuestions('Volcanoes', 1, 'GlobalEh', []);
    const generationPrompt = mockCreate.mock.calls[1][0].messages[1].content as string;
    const repairPrompt = mockCreate.mock.calls[2][0].messages[1].content as string;
    expect(generationPrompt).not.toContain('STYLE GUIDE MARKER');
    expect(repairPrompt).not.toContain('STYLE GUIDE MARKER');
    expect(generationPrompt.endsWith('\n')).toBe(true);
  });

  it('appends the style guide to both the generation and the repair prompt', async () => {
    mockOneQuestionThatNeedsRepair();
    const result = await generateQuestions('Volcanoes', 1, 'GlobalEh', [], {
      styleGuide: STYLE_GUIDE,
    });
    expect(result).toHaveLength(1);
    const generationPrompt = mockCreate.mock.calls[1][0].messages[1].content as string;
    const repairPrompt = mockCreate.mock.calls[2][0].messages[1].content as string;
    expect(generationPrompt).toContain(STYLE_GUIDE);
    expect(repairPrompt).toContain(STYLE_GUIDE);
  });
});

describe("generateQuestions — today's date and topic history (STE-305)", () => {
  const NOW = new Date('2026-11-29T15:30:00Z');

  function mockOneQuestionThatNeedsRepair() {
    mockCreate
      .mockResolvedValueOnce(coveragePlanResponse([{ subtopic: 'Movies of 2026', angle: 'what' }]))
      .mockResolvedValueOnce(
        generationResponse([
          { id: 'q1', question: 'Which film is scheduled for 2026?', answer: 'A film' },
        ])
      )
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: JSON.stringify({
                id: 'q1-repaired',
                category: 'Entertainment & Pop Culture',
                difficulty: 'Medium',
                question: 'Which studio released the film in 2026?',
                answer: 'Northlight',
                acceptableAnswers: [],
                explanation: 'It was released in 2026.',
                pillar: 'FreshPrints',
                tags: ['Global', 'FreshPrints', 'Entertainment & Pop Culture'],
                sourceUrl: 'https://example.com/source',
                sourceName: 'Example Source',
                status: 'pending',
              }),
            },
          },
        ],
      });
    mockBatchFactCheck
      .mockResolvedValueOnce({
        totalChecked: 1,
        results: [
          {
            questionId: 'q1',
            verdict: 'fail',
            coherence: 'fail',
            obviousness: 'pass',
            confidence: 80,
            reason: 'Describes a released film as upcoming.',
          },
        ],
      })
      .mockResolvedValueOnce(passingFactCheck(['q1-repaired']));
  }

  it('gives the generation and repair prompts the injected date and the tense and time-window rules', async () => {
    mockOneQuestionThatNeedsRepair();
    const result = await generateQuestions('Movies of 2026', 1, 'FreshPrints', [], { now: NOW });
    expect(result).toHaveLength(1);

    const generationPrompt = mockCreate.mock.calls[1][0].messages[1].content as string;
    const repairPrompt = mockCreate.mock.calls[2][0].messages[1].content as string;
    for (const prompt of [generationPrompt, repairPrompt]) {
      expect(prompt).toContain("Today's date is 2026-11-29.");
      expect(prompt).toContain('past tense');
      expect(prompt).toContain('Never describe it as upcoming or scheduled.');
      expect(prompt).toContain('keep every question inside that window as of today');
      expect(prompt).toContain('still true today');
    }
  });

  it('defaults to the current date when none is injected', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-03-04T01:00:00Z'));
    try {
      mockOneQuestionThatNeedsRepair();
      await generateQuestions('Movies of 2026', 1, 'FreshPrints', []);
    } finally {
      vi.useRealTimers();
    }
    const generationPrompt = mockCreate.mock.calls[1][0].messages[1].content as string;
    const repairPrompt = mockCreate.mock.calls[2][0].messages[1].content as string;
    expect(generationPrompt).toContain("Today's date is 2027-03-04.");
    expect(repairPrompt).toContain("Today's date is 2027-03-04.");
  });

  it("passes the topic's earlier questions to the planner, generation and repair prompts", async () => {
    mockOneQuestionThatNeedsRepair();
    const history = [
      { question: 'Which 2026 film won Best Picture?', answer: 'Earlier Answer One' },
      { question: 'Who directed the top 2026 box-office film?', answer: 'Earlier Answer Two' },
    ];
    await generateQuestions('Movies of 2026', 1, 'FreshPrints', history, { now: NOW });

    const planPrompt = mockCreate.mock.calls[0][0].messages[1].content as string;
    const generationPrompt = mockCreate.mock.calls[1][0].messages[1].content as string;
    const repairPrompt = mockCreate.mock.calls[2][0].messages[1].content as string;
    for (const ex of history) {
      expect(planPrompt).toContain(ex.question);
      expect(generationPrompt).toContain(`Q: "${ex.question}" — A: "${ex.answer}"`);
      expect(repairPrompt).toContain(`Q: "${ex.question}" — A: "${ex.answer}"`);
    }
  });
});

describe('computeStrategyQuotas', () => {
  it('matches the CONTENT_STRATEGY.md 30/30/25/15 split for an empty pool', () => {
    const quotas = computeStrategyQuotas({}, 20);
    const byPillar = Object.fromEntries(quotas.map((q) => [q.pillar, q.count]));

    expect(byPillar).toEqual({
      TimeCapsule: 6,
      GlobalEh: 6,
      FreshPrints: 5,
      GreatOutdoors: 3,
    });
    expect(quotas.reduce((sum, q) => sum + q.count, 0)).toBe(20);
  });

  it('boosts under-represented pillars relative to their strategy target', () => {
    // Pool is almost entirely GlobalEh — GlobalEh is already far over its 30% target share,
    // so a fresh Mixed batch should allocate it little to nothing.
    const quotas = computeStrategyQuotas(
      { GlobalEh: 97, TimeCapsule: 1, FreshPrints: 1, GreatOutdoors: 1 },
      20
    );
    const byPillar = Object.fromEntries(quotas.map((q) => [q.pillar, q.count]));

    expect(byPillar.GlobalEh ?? 0).toBeLessThan(6);
    expect(byPillar.GreatOutdoors).toBeGreaterThan(3);
    expect(quotas.reduce((sum, q) => sum + q.count, 0)).toBe(20);
  });

  it('always allocates every requested slot, never over- or under-counting', () => {
    for (const count of [1, 2, 3, 7, 13, 20]) {
      const quotas = computeStrategyQuotas({ TimeCapsule: 5, GlobalEh: 40 }, count);
      expect(quotas.reduce((sum, q) => sum + q.count, 0)).toBe(count);
      for (const quota of quotas) {
        expect(Object.keys(STRATEGY_PILLAR_TARGETS)).toContain(quota.pillar);
      }
    }
  });
});

describe('generateQuestions — content strategy mode (STE-309)', () => {
  function breakdownResponse(subtopics: { subtopic: string; hook: string }[]) {
    return { choices: [{ message: { content: JSON.stringify({ subtopics }) } }] };
  }

  function themedGeneration(items: Array<{ id: string; pillar: string }>) {
    const response = generationResponse(
      items.map((i) => ({ id: i.id, question: `Question ${i.id}?`, answer: `Answer ${i.id}` }))
    );
    const parsed = JSON.parse(response.choices[0].message.content) as {
      questions: Array<Record<string, unknown>>;
    };
    parsed.questions.forEach((q, i) => (q.pillar = items[i].pillar));
    return { choices: [{ message: { content: JSON.stringify(parsed) } }] };
  }

  it('leaves the original prompts in place when strategy is off', async () => {
    mockCreate
      .mockResolvedValueOnce(coveragePlanResponse([{ subtopic: 'Gretzky', angle: 'record' }]))
      .mockResolvedValueOnce(generationResponse([{ id: 'q1', question: 'Q?', answer: 'A' }]));
    mockBatchFactCheck.mockResolvedValue(passingFactCheck(['q1']));

    const result = await generateQuestions('Hockey', 1, 'GlobalEh', []);

    const generationPrompt = mockCreate.mock.calls[1][0].messages[1].content as string;
    expect(generationPrompt).not.toContain('content strategy');
    expect(mockBatchFactCheck.mock.calls[0][1]).toEqual({ strategy: false });
    expect(result[0].aiAnalysis.promptVersion).toBe('guardian-v1');
  });

  it('theme mode plans subtopics instead of angles and carries the strategy', async () => {
    mockCreate
      .mockResolvedValueOnce(
        breakdownResponse([
          { subtopic: 'Friends', hook: 'Everyone has seen it' },
          { subtopic: 'Seinfeld', hook: 'Endlessly quoted' },
        ])
      )
      .mockResolvedValueOnce(
        themedGeneration([
          { id: 'q1', pillar: 'TimeCapsule' },
          { id: 'q2', pillar: 'NotAPillar' },
        ])
      );
    mockBatchFactCheck.mockResolvedValue(passingFactCheck(['q1', 'q2']));

    const result = await generateQuestions('90s sitcoms', 2, 'GlobalEh', [], {
      strategy: 'theme',
    });

    const planPrompt = mockCreate.mock.calls[0][0].messages[1].content as string;
    expect(planPrompt).toContain('Plan a trivia batch for the theme "90s sitcoms"');
    expect(planPrompt).toContain('Fan-facing, not academic:');
    expect(planPrompt).not.toContain('who, what, when, where, record');

    const generationPrompt = mockCreate.mock.calls[1][0].messages[1].content as string;
    expect(generationPrompt).toContain('for the theme "90s sitcoms"');
    expect(generationPrompt).toContain('Friends — hook: Everyone has seen it');
    expect(generationPrompt).toContain('content strategy (strategy-v2.3)');
    // Round 6: hooks leaked into question text as lead-ins. The plan sends them to the reveal.
    expect(generationPrompt).toContain('Use its hook in the explanation (the reveal)');
    expect(generationPrompt).toContain('Never copy the hook');
    expect(generationPrompt).toContain('The US content test');
    expect(generationPrompt).toContain('No textbook questions:');
    expect(generationPrompt).toContain('There is no pillar or Canadian share to fill');
    expect(generationPrompt).not.toContain('for the "GlobalEh" pillar');

    expect(mockBatchFactCheck.mock.calls[0][1]).toEqual({ strategy: true });
    // The model's best-fit pillar is kept; an invalid one falls back to the pillar argument.
    expect(result.map((q) => q.pillar)).toEqual(['TimeCapsule', 'GlobalEh']);
    expect(result[0].aiAnalysis).toMatchObject({
      promptVersion: 'strategy-v2.3',
      subtopic: 'Friends',
    });
  });

  it('pillar mode gives the pillar its job and keeps the pillar fixed', async () => {
    mockCreate
      .mockResolvedValueOnce(breakdownResponse([{ subtopic: 'Pokémon', hook: 'Nostalgia' }]))
      .mockResolvedValueOnce(themedGeneration([{ id: 'q1', pillar: 'FreshPrints' }]));
    mockBatchFactCheck.mockResolvedValue(passingFactCheck(['q1']));

    const result = await generateQuestions('90s kids', 1, 'TimeCapsule', [], {
      strategy: 'pillar',
    });

    const planPrompt = mockCreate.mock.calls[0][0].messages[1].content as string;
    expect(planPrompt).toContain(
      'Every subtopic must fit this pillar. TimeCapsule: shared memories'
    );
    const generationPrompt = mockCreate.mock.calls[1][0].messages[1].content as string;
    expect(generationPrompt).toContain('for the "TimeCapsule" pillar');
    expect(generationPrompt).toContain('pillar TimeCapsule: shared memories');
    expect(result[0].pillar).toBe('TimeCapsule');
  });

  it('writes without a plan when the breakdown fails', async () => {
    mockCreate
      .mockRejectedValueOnce(new Error('planner down'))
      .mockResolvedValueOnce(themedGeneration([{ id: 'q1', pillar: 'GlobalEh' }]));
    mockBatchFactCheck.mockResolvedValue(passingFactCheck(['q1']));

    const result = await generateQuestions('Olympics', 1, 'GlobalEh', [], { strategy: 'theme' });

    const generationPrompt = mockCreate.mock.calls[1][0].messages[1].content as string;
    expect(generationPrompt).toContain('Choose 1 distinct, fan-friendly subtopics yourself');
    expect(result).toHaveLength(1);
    expect(result[0].aiAnalysis.subtopic).toBeUndefined();
  });
});

describe('parseThemeBreakdown', () => {
  it('drops blank and repeated subtopics and caps at the count', () => {
    const content = JSON.stringify({
      subtopics: [
        { subtopic: 'Friends', hook: 'a' },
        { subtopic: ' friends ', hook: 'dup' },
        { subtopic: '', hook: 'blank' },
        { subtopic: 'Seinfeld' },
        { subtopic: 'Frasier', hook: 'c' },
      ],
    });
    expect(parseThemeBreakdown(content, 2)).toEqual([
      { subtopic: 'Friends', hook: 'a' },
      { subtopic: 'Seinfeld', hook: '' },
    ]);
    expect(parseThemeBreakdown('not json', 3)).toEqual([]);
  });
});

describe('strategyScopeOf', () => {
  it('maps options to a scope', () => {
    expect(strategyScopeOf(undefined, 'GlobalEh')).toBeNull();
    expect(strategyScopeOf('pillar', 'GlobalEh')).toEqual({ kind: 'pillar', pillar: 'GlobalEh' });
    // A non-strategy pillar (e.g. "Mixed") can't carry a pillar job, so it is treated as a theme.
    expect(strategyScopeOf('pillar', 'Mixed')).toEqual({ kind: 'theme' });
    expect(strategyScopeOf('theme', 'GlobalEh')).toEqual({ kind: 'theme' });
  });
});
