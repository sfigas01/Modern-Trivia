/**
 * Make new questions, from a rough idea to a batch ready to load (STE-333).
 *
 *   1. npm run make:questions -- topics [--idea "road trips"]
 *      Suggests topics. The owner picks one.
 *   2. npm run make:questions -- generate --topic "<topic>" --count 10
 *      Plans, writes from sources, reviews for quality, fact-checks every claim, and removes
 *      duplicates and giveaways. Writes owner-review.md (no answers) and batch-WITH-ANSWERS.json.
 *   3. The owner reviews the table, then `npm run load:questions` loads the approved ones.
 *
 * Options: --count <n>, --avoid "topic; topic", --pillar <pillar>, --easy <0-1>, --hard <0-1>,
 *          --max-usd <n> (default 2)
 *
 * It only reads from production. It needs `.env.local` (ADMIN_API_KEY, PROD_URL) and
 * AI_INTEGRATIONS_OPENAI_API_KEY. Terminal output never contains answers.
 */
import { mkdir } from 'fs/promises';
import path from 'path';

import { isStrategyPillar } from '../server/lib/content-strategy-prompt';
import {
  DEFAULT_MIX,
  createPipelineDeps,
  generateSourcedQuestions,
  type PipelineLibraryQuestion,
} from '../server/lib/guardian-pipeline';
import { SpendTracker, renderQuestionTable } from '../server/lib/question-eval';
import { selectTopicContext } from '../server/lib/topic-context';
import { suggestTopics } from '../server/lib/topic-suggestions';
import { client, loadEnvLocal, parseFlags, writePrivate } from './admin-api';
import { installSpendTracking } from './spend-tracking';

type LibraryRow = PipelineLibraryQuestion & {
  pillar: string;
  difficulty: string;
  status: string;
  aiAnalysis?: { manualCheck?: unknown } | null;
};

const STYLE_EXAMPLES = 8;

async function readLibrary(): Promise<LibraryRow[]> {
  const env = loadEnvLocal();
  if (!env.ADMIN_API_KEY || !env.PROD_URL)
    throw new Error('.env.local needs ADMIN_API_KEY and PROD_URL.');
  const all = await client(env.PROD_URL, env.ADMIN_API_KEY).allQuestions();
  return (Array.from(all.values()) as unknown as LibraryRow[]).filter(
    (q) => q.status === 'approved' || q.status === 'pending'
  );
}

/** Hand-checked questions, spread across the batches the owner approved. */
function styleExamples(library: LibraryRow[]) {
  const checked = library.filter((q) => q.status === 'approved' && q.aiAnalysis?.manualCheck);
  const step = Math.max(1, Math.floor(checked.length / STYLE_EXAMPLES));
  return checked
    .filter((_, i) => i % step === 0)
    .slice(0, STYLE_EXAMPLES)
    .map((q) => ({
      question: q.question,
      answer: q.answer,
      explanation: q.explanation ?? '',
      difficulty: q.difficulty,
    }));
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);
  const text = (name: string) => {
    const value = flags.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };
  const number = (name: string, fallback: number, min: number, max: number) => {
    const value = flags.has(name) ? Number(text(name) || NaN) : fallback;
    if (!(value >= min && value <= max))
      throw new Error(`--${name} must be a number from ${min} to ${max}.`);
    return value;
  };
  const topic = text('topic');
  if (command !== 'topics' && !(command === 'generate' && topic)) {
    throw new Error(
      'Usage: npm run make:questions -- topics [--idea "…"] | generate --topic "…" [--count <n>]'
    );
  }
  const pillar = text('pillar') || 'GlobalEh';
  if (!isStrategyPillar(pillar)) throw new Error('--pillar is not a known pillar.');
  const count = Math.floor(number('count', command === 'topics' ? 5 : 10, 1, 30));
  const mix = {
    easy: number('easy', DEFAULT_MIX.easy, 0, 1),
    hard: number('hard', DEFAULT_MIX.hard, 0, 1),
  };
  const tracker = new SpendTracker(number('max-usd', 2, 0.01, 20));
  if (!process.env.AI_INTEGRATIONS_OPENAI_API_KEY)
    throw new Error('AI_INTEGRATIONS_OPENAI_API_KEY is not set.');

  const library = await readLibrary();
  // Before the OpenAI client exists, because the SDK keeps the fetch it finds when created.
  installSpendTracking(tracker);
  const deps = createPipelineDeps();

  if (command === 'topics') {
    const topics = await suggestTopics(
      {
        idea: text('idea') || undefined,
        count,
        library,
        avoid: text('avoid')
          .split(';')
          .map((t) => t.trim())
          .filter(Boolean),
      },
      deps
    );
    if (topics.length === 0) throw new Error('No topic passed the checks. Try another idea.');
    topics.forEach((t, i) => console.log(`${i + 1}. ${t.topic} [${t.pillar}]\n   ${t.reason}`));
    console.log(`Spent: $${tracker.totalUsd.toFixed(2)}`);
    return;
  }

  const { questions, stats } = await generateSourcedQuestions(
    {
      topic,
      count,
      fallbackPillar: pillar,
      library,
      topicExamples: selectTopicContext({ topic, pillar, existing: library }),
      styleExamples: styleExamples(library),
      mix,
    },
    deps
  );
  const runDir = path.join(
    process.cwd(),
    'reports',
    'make-questions',
    new Date().toISOString().replace(/[:.]/g, '-')
  );
  await mkdir(runDir, { recursive: true, mode: 0o700 });
  // "approved" is what the loader needs. The owner's review decides which rows stay in the file.
  const batch = questions.map(({ aiAnalysis, ...q }, i) => {
    // The subtopic can name the answer, and nothing reads it after this.
    const { subtopic: _subtopic, ...analysis } = aiAnalysis;
    return { row: String(i + 1), question: { ...q, status: 'approved', aiAnalysis: analysis } };
  });
  await writePrivate(path.join(runDir, 'batch-WITH-ANSWERS.json'), JSON.stringify(batch, null, 2));
  const table = renderQuestionTable(questions.map((question) => ({ topic, question })));
  await writePrivate(path.join(runDir, 'owner-review.md'), table);
  console.log(table);
  console.log(
    `Delivered ${stats.delivered} of ${count} from ${stats.drafted} drafts. ` +
      `Spent: $${tracker.totalUsd.toFixed(2)}. Files: ${path.relative(process.cwd(), runDir)}`
  );
}

main().catch((error) => {
  // JSON errors can quote a model reply, and so an answer.
  console.error(
    error instanceof SyntaxError
      ? 'A reply was not valid JSON.'
      : error instanceof Error
        ? error.message
        : 'Failed'
  );
  process.exit(1);
});
