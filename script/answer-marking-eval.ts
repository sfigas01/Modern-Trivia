/**
 * Fair marking eval (STE-349). Free: no AI calls, and it never writes to the app.
 *
 *   npm run eval:marking              # the committed cases (these also run with npm test)
 *   npm run eval:marking -- --live    # also replay live player disputes (needs .env.local)
 *
 * Prints ids and counts only, never a question, an answer or what a player typed.
 */
import { readFileSync } from 'fs';
import path from 'path';

import {
  confusedAnswers,
  replayDisputes,
  scoreMarking,
  type MarkingCase,
  type ReplayDispute,
  type ReplayQuestion,
} from '../server/lib/answer-marking-eval';
import { client, loadEnvLocal, parseFlags } from './admin-api';

const FIXTURE = 'test/fixtures/benchmark/answer-marking.json';

async function live(): Promise<void> {
  const env = loadEnvLocal();
  if (!env.ADMIN_API_KEY || !env.PROD_URL) {
    throw new Error('.env.local needs ADMIN_API_KEY and PROD_URL.');
  }
  const root = env.PROD_URL.replace(/\/$/, '');
  const questions = (await client(root, env.ADMIN_API_KEY).allQuestions()) as unknown as Map<
    string,
    ReplayQuestion
  >;
  const res = await fetch(`${root}/api/disputes`, {
    headers: { Authorization: `Bearer ${env.ADMIN_API_KEY}` },
  });
  if (!res.ok) throw new Error(`GET /api/disputes returned HTTP ${res.status}`);
  const result = replayDisputes((await res.json()) as ReplayDispute[], questions);

  console.log('\nPlayer disputes');
  console.log(`  Marked the way people decided: ${result.matching} of ${result.ruled}`);
  console.log(`  Waiting for a decision: ${result.waiting}`);
  console.log(`  Question changed since: ${result.outOfDate}`);
  for (const d of result.stillRefused) {
    console.log(`  still refused: question ${d.questionId}, dispute ${d.disputeId}`);
  }
  for (const d of result.wronglyAccepted) {
    console.log(`  wrongly accepted: question ${d.questionId}, dispute ${d.disputeId}`);
  }

  const pairs = confusedAnswers(Array.from(questions.values()));
  console.log(`\nLive questions that accept another question's answer: ${pairs.length}`);
  for (const p of pairs)
    console.log(`  ${p.questionId} accepts the answer of ${p.acceptsAnswerOf}`);
}

async function main(): Promise<void> {
  const cases = JSON.parse(
    readFileSync(path.join(process.cwd(), FIXTURE), 'utf8')
  ) as MarkingCase[];
  const score = scoreMarking(cases);
  console.log('Committed cases');
  console.log(`  Fair answers accepted: ${score.fairAccepted} of ${score.fair}`);
  console.log(`  Wrong answers refused: ${score.wrongRefused} of ${score.wrong}`);
  console.log(`  Known gaps: ${score.failures.length - score.regressions.length}`);
  if (score.regressions.length > 0) {
    console.log(`  Got worse: ${score.regressions.join(', ')}`);
    process.exitCode = 1;
  }
  if (parseFlags(process.argv.slice(2)).has('live')) await live();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'The marking eval failed.');
  process.exit(2);
});
