/**
 * STE-322: the staging novelty filter, run through the real duplicate detector with the provider
 * mocked, withholds reversed pairs within a batch and against the library, and keeps different
 * facts about the same person or thing. The judge here is a stand-in: the live pair evaluation
 * (`semantic-reversed-eval.json`) measures the real judge.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Question } from '@shared/models/questions';
import { filterNovelQuestions } from './novelty-filter';

const mocks = vi.hoisted(() => ({ chat: vi.fn(), embed: vi.fn() }));
vi.mock('./embeddings', async (original) => ({
  ...(await original<typeof import('./embeddings')>()),
  embedQuestions: mocks.embed,
  semanticClient: () => ({ chat: { completions: { create: mocks.chat } } }),
}));

const q = (id: string, question: string, answer: string) => ({ id, question, answer });

// Fixture questions are test data, never shown to the owner.
const blueArtist = q(
  'blue-artist',
  'Which singer-songwriter released the 1971 album Blue?',
  'Joni Mitchell'
);
const blueTitle = q(
  'blue-title',
  "What is the title of Joni Mitchell's 1971 album that includes the song 'River'?",
  'Blue'
);
const mitchellBirthplace = q(
  'mitchell-birthplace',
  'In which Canadian province was Joni Mitchell born?',
  'Alberta'
);
const goldRecord = q(
  'gold-record',
  'Who holds the record for the most Olympic gold medals?',
  'Michael Phelps'
);
const phelpsRecord = q(
  'phelps-record',
  'Michael Phelps holds what Olympic record?',
  'Most Olympic gold medals'
);
const phelpsBirthplace = q(
  'phelps-birthplace',
  'In which US city was Michael Phelps born?',
  'Baltimore'
);

// The pairs a correct judge calls the same fact. Everything else is distinct.
const reversedPairs = new Set([
  [blueArtist.question, blueTitle.question].sort().join('|'),
  [goldRecord.question, phelpsRecord.question].sort().join('|'),
]);

beforeEach(() => {
  vi.resetAllMocks();
  // Orthogonal vectors, so only the answer-in-question rule can retrieve a pair.
  mocks.embed.mockImplementation(
    async (qs: Question[]) => new Map(qs.map((x, i) => [x.id, qs.map((_, j) => (i === j ? 1 : 0))]))
  );
  mocks.chat.mockImplementation(async (request: { messages: { content: string }[] }) => {
    const pair = JSON.parse(request.messages[1].content) as {
      a: { question: string };
      b: { question: string };
    };
    const key = [pair.a.question, pair.b.question].sort().join('|');
    const verdict = reversedPairs.has(key) ? 'equivalent' : 'distinct';
    return {
      choices: [{ message: { content: JSON.stringify({ assessment: 'Compared.', verdict }) } }],
    };
  });
});

describe('novelty filter: reversed duplicates (STE-322)', () => {
  it('withholds a within-batch reversed pair and keeps a different fact about the same artist', async () => {
    const r = await filterNovelQuestions([blueArtist, blueTitle, mitchellBirthplace], []);
    expect(r.kept.map((x) => x.id)).toEqual(['blue-artist', 'mitchell-birthplace']);
    expect(r.dropped).toHaveLength(1);
    expect(r.dropped[0]).toMatchObject({
      reason: 'duplicate_within_batch',
      matchedBatchId: 'blue-artist',
    });
    expect(r.dropped[0].question.id).toBe('blue-title');
  });

  it('withholds a new question that reverses one already in the library', async () => {
    const r = await filterNovelQuestions([phelpsRecord, phelpsBirthplace], [goldRecord]);
    expect(r.kept.map((x) => x.id)).toEqual(['phelps-birthplace']);
    expect(r.dropped).toHaveLength(1);
    expect(r.dropped[0]).toMatchObject({
      reason: 'duplicate_of_existing',
      matchedExistingId: 'gold-record',
    });
  });

  it('withholds the reverse in the other direction too', async () => {
    const r = await filterNovelQuestions([goldRecord], [phelpsRecord]);
    expect(r.kept).toEqual([]);
    expect(r.dropped[0]).toMatchObject({
      reason: 'duplicate_of_existing',
      matchedExistingId: 'phelps-record',
    });
  });
});
