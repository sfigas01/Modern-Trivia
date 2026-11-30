/**
 * Apply the owner's library-review decisions to PRODUCTION (STE-319).
 *
 * SAFETY
 *   - Dry run by default: prints an answer-free list of what would change and writes nothing.
 *   - --apply writes through PATCH /api/admin/questions/:id/field, which logs every old and new
 *     value in the server's question changelog. It never calls DELETE.
 *   - Retiring sets status to "rejected" (out of play, restorable).
 *   - Every applied edit is appended to an undo log; --undo <log> reverses it, skipping any field
 *     someone changed since.
 *   - Work goes in a small first batch, then regular batches, and each batch is read back.
 *
 * Usage:
 *   npm run apply:decisions -- --plan <plan.json>                    # dry run
 *   npm run apply:decisions -- --plan <plan.json> --apply --limit 5  # first 5 questions only
 *   npm run apply:decisions -- --plan <plan.json> --apply            # the rest (already-done skipped)
 *   npm run apply:decisions -- --undo <applied.json> [--apply]       # reverse a run (dry run without --apply)
 *   Options: --first <n> (default 5), --batch <n> (default 20)
 *
 * Needs `.env.local` with ADMIN_API_KEY and PROD_URL (see docs/guides/content-sweep-plan.md).
 * Plans and logs contain answers: keep them in the gitignored reports/ folder.
 */
import { existsSync, readFileSync } from 'fs';
import { appendFile, chmod, mkdir, writeFile } from 'fs/promises';
import path from 'path';

import {
  buildUndo,
  describePlan,
  planEdits,
  planSchema,
  toBatches,
  verifyApplied,
  type CurrentQuestion,
  type FieldEdit,
  type QuestionEdits,
} from '../server/lib/apply-decisions';

const ROOT = process.cwd();
const LOG_ROOT = path.join(ROOT, 'reports', 'apply-decisions');

function parseFlags(argv: string[]): Map<string, string | true> {
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(token.slice(2), next);
      i++;
    } else flags.set(token.slice(2), true);
  }
  return flags;
}

function loadEnvLocal(): Record<string, string> {
  const envPath = path.join(ROOT, '.env.local');
  if (!existsSync(envPath)) throw new Error('Missing .env.local (ADMIN_API_KEY and PROD_URL).');
  const env: Record<string, string> = {};
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#') || !t.includes('=')) continue;
    const eq = t.indexOf('=');
    env[t.slice(0, eq).trim()] = t
      .slice(eq + 1)
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

/** The app allows about 100 requests a minute; on 429, wait as told (or back off) and retry. */
async function withRetry(send: () => Promise<Response>): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await send();
    if (res.status !== 429 || attempt >= 8) return res;
    const retryAfter = Number(res.headers.get('retry-after'));
    const waitMs = retryAfter > 0 ? retryAfter * 1000 : Math.min(2 ** attempt * 5000, 60_000);
    console.log(`  rate limited; waiting ${Math.round(waitMs / 1000)}s`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

function client(baseUrl: string, apiKey: string) {
  const root = baseUrl.replace(/\/$/, '');
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
  return {
    /**
     * Every question, any status. The admin list sorts by createdAt only, and many rows share a
     * timestamp, so one paging can skip rows; page several ways and merge by id.
     */
    async allQuestions(): Promise<Map<string, CurrentQuestion>> {
      // A row's values come from the LAST page it was seen on, which is the newest read.
      const byId = new Map<string, CurrentQuestion>();
      let total = Infinity;
      for (const size of [200, 150, 100, 75, 50, 40, 30, 25, 20, 10]) {
        for (let offset = 0; ; offset += size) {
          const res = await withRetry(() =>
            fetch(`${root}/api/admin/questions?status=all&limit=${size}&offset=${offset}`, {
              headers,
            })
          );
          if (!res.ok) throw new Error(`GET /api/admin/questions returned HTTP ${res.status}`);
          const page = (await res.json()) as { questions: CurrentQuestion[]; total: number };
          total = page.total;
          for (const q of page.questions) byId.set(q.id, q);
          if (page.questions.length < size) break;
        }
        if (byId.size >= total) return byId;
      }
      throw new Error(`Could only read ${byId.size} of ${total} questions. Nothing was written.`);
    },
    async patchField(id: string, field: string, value: unknown): Promise<void> {
      const res = await withRetry(() =>
        fetch(`${root}/api/admin/questions/${encodeURIComponent(id)}/field`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ field, value, aiSuggested: field !== 'status' }),
        })
      );
      if (!res.ok)
        throw new Error(`PATCH ${field} on ${id.slice(0, 8)} returned HTTP ${res.status}`);
    },
  };
}

async function writePrivate(file: string, content: string): Promise<void> {
  await writeFile(file, content, { mode: 0o600 });
  await chmod(file, 0o600);
}

async function applyQuestions(
  api: ReturnType<typeof client>,
  batches: QuestionEdits[][],
  logFile: string
): Promise<void> {
  for (const [i, batch] of batches.entries()) {
    console.log(`Batch ${i + 1}/${batches.length}: ${batch.length} question(s)`);
    for (const q of batch) {
      for (const edit of q.edits) {
        await api.patchField(q.id, edit.field, edit.newValue);
        await appendFile(logFile, JSON.stringify(edit) + '\n', { mode: 0o600 });
      }
    }
    const live = await api.allQuestions();
    const failed = batch.filter((q) => !verifyApplied(q, live.get(q.id)));
    if (failed.length) {
      throw new Error(`Read-back failed for ${failed.map((q) => q.row).join(', ')}. Stopping.`);
    }
    console.log(`  verified ${batch.length}`);
  }
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  const env = loadEnvLocal();
  if (!env.ADMIN_API_KEY || !env.PROD_URL)
    throw new Error('.env.local needs ADMIN_API_KEY and PROD_URL.');
  const api = client(env.PROD_URL, env.ADMIN_API_KEY);
  const apply = flags.get('apply') === true;
  const runId = new Date().toISOString().replace(/[:.]/g, '-');

  const undoPath = flags.get('undo');
  if (typeof undoPath === 'string') {
    const applied = readFileSync(undoPath, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as FieldEdit);
    const live = await api.allQuestions();
    const undo = buildUndo(applied).filter((e) => {
      const ok =
        JSON.stringify(live.get(e.id)?.[e.field] ?? null) === JSON.stringify(e.oldValue ?? null);
      if (!ok) console.log(`  skip ${e.row} ${e.field}: changed since this run`);
      return ok;
    });
    console.log(
      `Undo: ${undo.length} field(s) to restore.${apply ? '' : ' Dry run: add --apply to write.'}`
    );
    if (!apply) return;
    await mkdir(LOG_ROOT, { recursive: true, mode: 0o700 });
    const log = path.join(LOG_ROOT, `undo-${runId}.jsonl`);
    for (const e of undo) {
      await api.patchField(e.id, e.field, e.newValue);
      await appendFile(log, JSON.stringify(e) + '\n', { mode: 0o600 });
    }
    console.log(`Restored ${undo.length} field(s). Log: ${path.relative(ROOT, log)}`);
    return;
  }

  const planPath = flags.get('plan');
  if (typeof planPath !== 'string')
    throw new Error('Pass --plan <plan.json> or --undo <applied.jsonl>.');
  const plan = planSchema.parse(JSON.parse(readFileSync(planPath, 'utf8')));
  const live = await api.allQuestions();
  const { questions, problems } = planEdits(plan, live);
  if (problems.length) {
    for (const p of problems) console.error(`  problem: ${p}`);
    throw new Error('The plan has problems. Nothing was written.');
  }
  const edits = questions.flatMap((q) => q.edits);
  const retiring = questions.filter((q) => q.edits.some((e) => e.field === 'status')).length;
  console.log(
    `${plan.length} plan entries; ${questions.length} question(s) still to change (${retiring} to retire), ${edits.length} field edit(s).`
  );
  for (const line of describePlan(questions)) console.log('  ' + line);
  if (!apply) {
    console.log('Dry run: nothing written. Add --apply to write.');
    return;
  }
  if (questions.length === 0) {
    console.log('Nothing left to apply.');
    return;
  }
  const limit = Number(flags.get('limit') ?? questions.length);
  if (!Number.isInteger(limit) || limit < 1)
    throw new Error('--limit must be a whole number, 1 or more.');
  const todo = questions.slice(0, limit);
  // toBatches rejects a non-positive or fractional batch size before anything is written.
  const batches = toBatches(
    todo,
    Number(flags.get('first') ?? 5),
    Number(flags.get('batch') ?? 20)
  );
  await mkdir(LOG_ROOT, { recursive: true, mode: 0o700 });
  const logFile = path.join(LOG_ROOT, `applied-${runId}.jsonl`);
  await writePrivate(logFile, '');
  try {
    await applyQuestions(api, batches, logFile);
  } finally {
    console.log(
      `Undo log: ${path.relative(ROOT, logFile)} (npm run apply:decisions -- --undo <that file>)`
    );
  }
  console.log(`Applied ${todo.length} question(s).`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Apply failed');
  process.exit(1);
});
