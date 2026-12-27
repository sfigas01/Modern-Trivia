/**
 * Close reviewed player disputes in PRODUCTION (STE-349).
 *
 *   npm run close:disputes -- --plan <plan.json>             # dry run
 *   npm run close:disputes -- --plan <plan.json> --apply     # needs the owner's approval
 *   npm run close:disputes -- --undo <closed.jsonl> [--apply]
 *   Options: --first <n> (default 5), --batch <n> (default 20)
 *
 * Plan: [{ "id": "<dispute id>", "status": "resolved" | "rejected", "reason": "<no answers>" }]
 *
 * It only touches pending disputes, never deletes, reads every batch back, and writes an undo log.
 * It prints ids and counts only. Needs .env.local with ADMIN_API_KEY and PROD_URL.
 */
import { readFileSync } from 'fs';
import { appendFile, mkdir } from 'fs/promises';
import path from 'path';

import { toBatches } from '../server/lib/apply-decisions';
import {
  closePlanSchema,
  planCloses,
  stillAsPlanned,
  undoCloses,
  unverified,
  type DisputeChange,
} from '../server/lib/close-disputes';
import { client, loadEnvLocal, parseFlags, writePrivate } from './admin-api';

const LOG_ROOT = path.join(process.cwd(), 'reports', 'close-disputes');

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  const env = loadEnvLocal();
  if (!env.ADMIN_API_KEY || !env.PROD_URL)
    throw new Error('.env.local needs ADMIN_API_KEY and PROD_URL.');
  const api = client(env.PROD_URL, env.ADMIN_API_KEY);
  const planPath = flags.get('plan');
  const undoPath = flags.get('undo');
  if ((typeof planPath === 'string') === (typeof undoPath === 'string'))
    throw new Error('Pass either --plan <plan.json> or --undo <closed.jsonl>.');

  const live = await api.allDisputes();
  let changes: DisputeChange[];
  if (typeof undoPath === 'string') {
    const applied = readFileSync(undoPath, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as DisputeChange);
    const undo = undoCloses(applied, live);
    for (const id of undo.skipped) console.log(`  skip ${id}: changed since this run`);
    changes = undo.changes;
  } else {
    const plan = closePlanSchema.parse(JSON.parse(readFileSync(planPath as string, 'utf8')));
    const result = planCloses(plan, live);
    if (result.problems.length) {
      for (const p of result.problems) console.error(`  problem: ${p}`);
      throw new Error('The plan has problems. Nothing was written.');
    }
    console.log(`${plan.length} in the plan; ${result.alreadyDone} already closed.`);
    changes = result.changes;
  }

  const counts = new Map<string, number>();
  for (const c of changes) counts.set(c.to.status, (counts.get(c.to.status) ?? 0) + 1);
  console.log(`${changes.length} dispute(s) to change.`);
  for (const [status, n] of Array.from(counts)) console.log(`  to ${status}: ${n}`);
  if (flags.get('apply') !== true) {
    console.log('Dry run: nothing written. Add --apply to write.');
    return;
  }
  if (changes.length === 0) return;

  const batches = toBatches(
    changes,
    Number(flags.get('first') ?? 5),
    Number(flags.get('batch') ?? 20)
  );
  await mkdir(LOG_ROOT, { recursive: true, mode: 0o700 });
  const kind = undoPath ? 'undo' : 'closed';
  const log = path.join(
    LOG_ROOT,
    `${kind}-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`
  );
  await writePrivate(log, '');
  try {
    for (const [i, batch] of batches.entries()) {
      for (const change of batch) {
        if (!stillAsPlanned(change, await api.allDisputes()))
          throw new Error(`${change.id} changed since the plan was read. Stopping.`);
        await api.patchDispute(change.id, change.to);
        await appendFile(log, JSON.stringify(change) + '\n', { mode: 0o600 });
      }
      const failed = unverified(batch, await api.allDisputes());
      if (failed.length) throw new Error(`Read-back failed for ${failed.join(', ')}. Stopping.`);
      console.log(`Batch ${i + 1}/${batches.length}: verified ${batch.length}`);
    }
  } finally {
    console.log(`Undo log: ${path.relative(process.cwd(), log)}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Closing disputes failed');
  process.exit(1);
});
