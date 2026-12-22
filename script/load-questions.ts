/**
 * Load new, owner-approved questions into PRODUCTION (STE-333).
 *
 * SAFETY
 *   - Dry run by default: prints an answer-free summary and writes nothing.
 *   - Refuses the whole batch if any question fails a check (see server/lib/load-questions.ts).
 *   - Writes a small first batch, then regular batches, and reads each one back.
 *   - Logs every loaded question. `npm run apply:decisions -- --undo <log> --apply` takes them out
 *     of play by setting them to "rejected". Nothing is ever deleted.
 *
 * Usage:
 *   npm run load:questions -- --batch-file <batch.json>                    # dry run
 *   npm run load:questions -- --batch-file <batch.json> --apply --limit 5  # first 5 only
 *   npm run load:questions -- --batch-file <batch.json> --apply            # the rest
 *
 * Needs `.env.local` with ADMIN_API_KEY and PROD_URL. See docs/guides/apply-decisions.md.
 */
import { readFileSync } from 'fs';
import { appendFile, mkdir } from 'fs/promises';
import path from 'path';

import { toBatches } from '../server/lib/apply-decisions';
import {
  describeLoad,
  loadBatchSchema,
  matchesLive,
  planLoad,
  undoEntry,
} from '../server/lib/load-questions';
import { client, loadEnvLocal, parseFlags, writePrivate } from './admin-api';

const LOG_ROOT = path.join(process.cwd(), 'reports', 'load-questions');

function readJson(file: string): unknown {
  const raw = readFileSync(file, 'utf8');
  try {
    return JSON.parse(raw);
  } catch {
    // JSON.parse's own message quotes the file, and so an answer.
    throw new Error('The batch file is not valid JSON. Nothing was written.');
  }
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  const file = flags.get('batch-file');
  if (typeof file !== 'string') throw new Error('Pass --batch-file <batch.json>.');
  const parsed = loadBatchSchema.safeParse(readJson(file));
  if (!parsed.success) {
    // Paths and codes only: a full message can repeat the value, and so an answer.
    for (const i of parsed.error.issues) console.error(`  problem: ${i.path.join('.')} ${i.code}`);
    throw new Error('The batch file is not valid. Nothing was written.');
  }
  const env = loadEnvLocal();
  if (!env.ADMIN_API_KEY || !env.PROD_URL)
    throw new Error('.env.local needs ADMIN_API_KEY and PROD_URL.');
  const api = client(env.PROD_URL, env.ADMIN_API_KEY);

  const live = await api.allQuestions();
  const { toLoad, alreadyLoaded, problems } = planLoad(parsed.data, live);
  if (problems.length) {
    for (const p of problems) console.error(`  problem: ${p}`);
    throw new Error('The batch has problems. Nothing was written.');
  }
  const approved = Array.from(live.values()).filter((q) => q.status === 'approved').length;
  console.log(
    `${parsed.data.length} in the batch; ${alreadyLoaded} already loaded; ${toLoad.length} to load. ` +
      `Approved questions: ${approved} now, ${approved + toLoad.length} after.`
  );
  for (const line of describeLoad(toLoad)) console.log('  ' + line);
  if (flags.get('apply') !== true) {
    console.log('Dry run: nothing written. Add --apply to write.');
    return;
  }
  if (toLoad.length === 0) {
    console.log('Nothing left to load.');
    return;
  }
  const limit = Number(flags.get('limit') ?? toLoad.length);
  if (!Number.isInteger(limit) || limit < 1)
    throw new Error('--limit must be a whole number, 1 or more.');
  const batches = toBatches(toLoad.slice(0, limit), 5, 20);
  await mkdir(LOG_ROOT, { recursive: true, mode: 0o700 });
  const logFile = path.join(
    LOG_ROOT,
    `loaded-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`
  );
  await writePrivate(logFile, '');
  try {
    for (const [i, batch] of batches.entries()) {
      console.log(`Batch ${i + 1}/${batches.length}: ${batch.length} question(s)`);
      for (const entry of batch) {
        // Logged first: if the reply is lost, the question may still be live and must be undoable.
        await appendFile(logFile, JSON.stringify(undoEntry(entry)) + '\n', { mode: 0o600 });
        await api.createQuestion(entry.question);
      }
      const after = await api.allQuestions();
      const failed = batch.filter((e) => !matchesLive(e, after.get(e.question.id)));
      if (failed.length)
        throw new Error(`Read-back failed for ${failed.map((e) => e.row).join(', ')}. Stopping.`);
      console.log(`  verified ${batch.length}`);
    }
  } finally {
    console.log(
      `Undo log: ${path.relative(process.cwd(), logFile)} (npm run apply:decisions -- --undo <that file>)`
    );
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Load failed');
  process.exit(1);
});
