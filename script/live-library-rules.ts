/**
 * Live library rules (STE-349): checks the questions players see today. Read-only, no key needed,
 * no AI calls. The report has ids, rules and counts, never a question or an answer.
 *
 *   npm run check:rules [-- --out <dir>]
 *
 * Exits 1 when there is a serious finding, 2 when the library could not be read.
 */
import { mkdir, writeFile } from 'fs/promises';
import path from 'path';

import {
  checkLiveRules,
  renderLiveRules,
  type LiveQuestion,
} from '../server/lib/live-library-rules';
import { parseFlags } from './admin-api';

const PROD_URL = 'https://superquestly.up.railway.app';

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  const out = String(flags.get('out') ?? 'reports/live-rules');
  const root = (process.env.PROD_URL ?? PROD_URL).replace(/\/$/, '');

  const res = await fetch(`${root}/api/questions`);
  if (!res.ok) throw new Error(`GET /api/questions returned HTTP ${res.status}`);
  const { questions } = (await res.json()) as { questions?: LiveQuestion[] };
  // An empty library means the read went wrong. It must never count as a pass.
  if (!Array.isArray(questions) || questions.length === 0) {
    throw new Error('GET /api/questions returned no questions.');
  }

  const report = checkLiveRules(questions);
  const markdown = renderLiveRules(report);
  await mkdir(out, { recursive: true });
  await writeFile(path.join(out, 'live-rules.json'), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(path.join(out, 'live-rules.md'), markdown);
  console.log(markdown);
  if (report.bySeverity.high > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'The live library check failed.');
  process.exit(2);
});
