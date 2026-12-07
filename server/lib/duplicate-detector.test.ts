import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Question } from '@shared/models/questions';
import { duplicateFindingKey, duplicatePairKey } from '@shared/models/quality-sweep';
import { detectDuplicates } from './duplicate-detector';
const mocks = vi.hoisted(() => ({ chat: vi.fn(), embed: vi.fn() }));
vi.mock('./embeddings', async (original) => ({
  ...(await original<typeof import('./embeddings')>()),
  embedQuestions: mocks.embed,
  semanticClient: () => ({ chat: { completions: { create: mocks.chat } } }),
}));
const q = (id: string, question: string, answer: string) => ({ id, question, answer }) as Question;
const pair = [
  q('a', 'Who wrote Hamlet?', 'Shakespeare'),
  q('b', 'Name the author of Hamlet.', 'William Shakespeare'),
];
function verdict(value: string) {
  return {
    choices: [
      {
        message: {
          content: JSON.stringify({
            assessment: 'Scoped facts and answer referents compared.',
            verdict: value,
          }),
        },
      },
    ],
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.embed.mockImplementation(async (qs: Question[]) => new Map(qs.map((q) => [q.id, [1, 0]])));
  mocks.chat.mockResolvedValue(verdict('equivalent'));
});
describe('semantic duplicate detection', () => {
  it('uses the merged mini config while retaining strict structured adjudication', async () => {
    await detectDuplicates(pair);
    const [request, options] = mocks.chat.mock.calls[0];
    expect(request).toEqual(
      expect.objectContaining({
        model: 'gpt-5.4-mini',
        reasoning_effort: 'none',
        max_completion_tokens: 512,
        response_format: expect.objectContaining({
          type: 'json_schema',
          json_schema: expect.objectContaining({ strict: true }),
        }),
      })
    );
    expect(request).not.toHaveProperty('max_tokens');
    expect(request).not.toHaveProperty('temperature');
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });
  it('detects paraphrases even when answer spelling differs', async () => {
    const r = await detectDuplicates(pair);
    expect(r.status).toBe('complete');
    expect(r.duplicatesByType.semantic_duplicate).toBe(1);
  });
  it('does not normalize away meaningful answer punctuation such as a negative sign', async () => {
    mocks.chat.mockResolvedValue(verdict('conflict'));
    const r = await detectDuplicates([
      q('a', 'What is the signed result?', '-2'),
      q('b', 'What is the signed result?', '2'),
    ]);
    expect(r.duplicatesByType.answer_conflict).toBe(1);
  });
  it('recognizes exact same-answer pairs without adjudication', async () => {
    const r = await detectDuplicates([pair[0], { ...pair[0], id: 'b' }]);
    expect(r.duplicatesByType.exact).toBe(1);
    expect(mocks.chat).not.toHaveBeenCalled();
  });
  it.each(['Who wrote Hamlet?', 'Who was the writer of Hamlet?'])(
    'checks conflicts through exact/fuzzy paths: %s',
    async (question) => {
      mocks.chat.mockResolvedValue(verdict('conflict'));
      const r = await detectDuplicates([pair[0], q('b', question, 'Another writer')]);
      expect(r.duplicatesByType.answer_conflict).toBe(1);
      expect(r.duplicatesByType.exact).toBe(0);
    }
  );
  it('does not merge same-topic distinct facts or time periods', async () => {
    mocks.chat.mockResolvedValue(verdict('distinct'));
    const r = await detectDuplicates([
      q('a', 'Who won the 2020 tournament?', 'A'),
      q('b', 'Who won the 2021 tournament?', 'B'),
    ]);
    expect(r.duplicatesFound).toEqual([]);
    expect(r.status).toBe('complete');
  });
  it('reports ambiguity separately from confirmed conflicts', async () => {
    mocks.chat.mockResolvedValue(verdict('uncertain'));
    expect((await detectDuplicates(pair)).duplicatesByType.review_required).toBe(1);
  });
  it('does not trust malformed structured verdicts', async () => {
    mocks.chat.mockResolvedValue({ choices: [{ message: { content: '{"isDuplicate":true}' } }] });
    const r = await detectDuplicates(pair);
    expect(r.status).toBe('incomplete');
    expect(r.failedPairs).toBe(1);
  });
  it('reports provider failure without exposing its response', async () => {
    mocks.chat.mockRejectedValue(new Error('private answer/provider secret'));
    const r = await detectDuplicates(pair);
    expect(r.status).toBe('incomplete');
    expect(JSON.stringify(r)).not.toContain('private answer/provider secret');
  });
  it('reports every pair as failed when embedding/cache fails', async () => {
    mocks.embed.mockRejectedValue(new Error('cache down'));
    const r = await detectDuplicates([...pair, q('c', 'Third question?', 'Other')]);
    expect(r.status).toBe('incomplete');
    expect(r.failedPairs).toBe(3);
  });
  it('excludes existing-versus-existing comparisons and forwards persist IDs', async () => {
    const persistIds = new Set(['a', 'b']);
    const r = await detectDuplicates([...pair, q('c', 'Third question?', 'Other')], {
      scopeIds: new Set(['c']),
      persistIds,
    });
    expect(r.totalPairsChecked).toBe(2);
    expect(mocks.chat).toHaveBeenCalledTimes(2);
    expect(mocks.embed.mock.calls[0][1].persistIds).toBe(persistIds);
  });
  it('keeps output in input-pair order despite parallel completions', async () => {
    mocks.chat.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(verdict('equivalent')), 10))
    );
    const r = await detectDuplicates([...pair, q('c', 'Third question?', 'Other')]);
    expect(r.duplicatesFound.map((m) => m.questionIdA + m.questionIdB)).toEqual(['ab', 'ac', 'bc']);
  });
  it('versions dismissal keys by content and finding type and preserves pair orientation', async () => {
    const original = (await detectDuplicates(pair)).duplicatesFound[0];
    const reversed = (await detectDuplicates([...pair].reverse())).duplicatesFound[0];
    expect(duplicateFindingKey(original)).toBe(duplicateFindingKey(reversed));
    const edited = (await detectDuplicates([pair[0], { ...pair[1], answer: 'W. Shakespeare' }]))
      .duplicatesFound[0];
    expect(edited.findingKey).not.toBe(original.findingKey);
    mocks.chat.mockResolvedValue(verdict('conflict'));
    expect((await detectDuplicates(pair)).duplicatesFound[0].findingKey).not.toBe(
      original.findingKey
    );
    expect(original.findingKey).not.toBe(duplicatePairKey('a', 'b'));
  });
  it('returns promptly and aborts outstanding paid work at the stage deadline', async () => {
    mocks.chat.mockImplementation(
      (_body, { signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted')))
        )
    );
    const r = await detectDuplicates(pair, { deadlineMs: 10 });
    expect(r.status).toBe('incomplete');
    expect(mocks.chat.mock.calls[0][1].signal.aborted).toBe(true);
  });
  it('bounds adjudication cost and reports omitted candidate pairs as incomplete', async () => {
    mocks.chat.mockResolvedValue(verdict('distinct'));
    const questions = Array.from({ length: 33 }, (_, i) =>
      q(String(i), `Question ${i}?`, `Answer ${i}`)
    );
    const report = await detectDuplicates(questions);
    expect(mocks.chat).toHaveBeenCalledTimes(500);
    expect(report.totalPairsChecked).toBe(528);
    expect(report.failedPairs).toBe(28);
    expect(report.status).toBe('incomplete');
  });
  describe('reversed pairs (STE-322)', () => {
    const phelps = [
      q('a', 'Who holds the record for the most Olympic gold medals?', 'Michael Phelps'),
      q('b', 'Michael Phelps holds what Olympic record?', 'Most Olympic gold medals'),
    ];
    // Orthogonal vectors: nothing is similar unless a test says so.
    const orthogonal = async (qs: Question[]) =>
      new Map(qs.map((x, i) => [x.id, qs.map((_, j) => (i === j ? 1 : 0))]));

    it('gives the judge the owner definition, including reversed pairs and distinct facts', async () => {
      await detectDuplicates(phelps);
      const system = mocks.chat.mock.calls[0][0].messages[0].content as string;
      expect(system).toContain('in either direction');
      expect(system).toContain('REVERSED pairs');
      expect(system).toContain('Michael Phelps holds what Olympic record?');
      expect(system).toContain(
        'Different facts about the same person, place or thing are distinct'
      );
      expect(system).not.toContain('Compare the OUTERMOST requested output');
    });
    it('sends a question that names the other question answer to the judge', async () => {
      mocks.embed.mockImplementation(orthogonal);
      const r = await detectDuplicates(phelps);
      expect(mocks.chat).toHaveBeenCalledTimes(1);
      expect(r.duplicatesFound).toHaveLength(1);
      expect(r.duplicatesFound[0].matchType).toBe('conceptual');
    });
    it('finds a reversed pair through question-plus-answer vectors', async () => {
      const reversed = [
        q('a', 'What is the chemical symbol for gold?', 'Au'),
        q('b', 'Which element has the chemical symbol Au?', 'Gold'),
      ];
      mocks.embed
        .mockImplementationOnce(orthogonal)
        .mockImplementationOnce(async (qs: Question[]) => new Map(qs.map((x) => [x.id, [1, 0]])));
      const r = await detectDuplicates(reversed);
      expect(mocks.chat).toHaveBeenCalledTimes(1);
      expect(r.duplicatesFound[0].matchType).toBe('semantic_duplicate');
      expect(r.duplicatesFound[0].similarityScore).toBe(1);
    });
    it('embeds question plus answer without the cache, so nothing is stored', async () => {
      await detectDuplicates(phelps, { persistIds: new Set(['a']) });
      const [texts, options] = mocks.embed.mock.calls[1];
      expect(texts.map((x: Question) => x.question)).toEqual([
        'Who holds the record for the most Olympic gold medals? Answer: Michael Phelps',
        'Michael Phelps holds what Olympic record? Answer: Most Olympic gold medals',
      ]);
      expect(options.cache).toBeNull();
      expect(options.persistIds).toBeUndefined();
    });
    it('keeps different facts about the same person distinct when the judge says so', async () => {
      mocks.embed.mockImplementation(orthogonal);
      mocks.chat.mockResolvedValue(verdict('distinct'));
      const r = await detectDuplicates([
        phelps[0],
        q('c', 'In which US city was Michael Phelps born?', 'Baltimore'),
      ]);
      expect(mocks.chat).toHaveBeenCalledTimes(1);
      expect(r.duplicatesFound).toEqual([]);
    });
    it('ignores short answers that are too generic to match inside another question', async () => {
      mocks.embed.mockImplementation(orthogonal);
      await detectDuplicates([
        q('a', 'How many legs does a spider have?', '8'),
        q('b', 'Which element has atomic number 8?', 'Oxygen'),
      ]);
      expect(mocks.chat).not.toHaveBeenCalled();
    });
  });
  it('does no paid work when no pairs are in scope', async () => {
    expect((await detectDuplicates(pair, { scopeIds: new Set() })).totalPairsChecked).toBe(0);
    expect(mocks.embed).not.toHaveBeenCalled();
  });
});
