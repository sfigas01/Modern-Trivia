/**
 * Library playability check (STE-318) — READ-ONLY.
 *
 * Checks every approved question in production for the three playability problems described in
 * server/lib/library-check.ts: correct (Wikipedia evidence check), unambiguous (other answers and
 * answer shape) and not a duplicate (reversed pairs included). It only sends GET requests to the
 * app, so it cannot change production data.
 *
 * Usage:
 *   npm run check:library -- --dry-run          # fetch and count; no AI calls
 *   npm run check:library -- --limit 10         # trial run on the first 10 questions
 *   npm run check:library                       # full run (spend cap $8)
 *   npm run check:library -- --run <dir>        # resume an interrupted run
 *   Other flags: --skip-evidence, --skip-duplicates, --max-usd <n>,
 *   --concurrency <n> and --wiki-interval-ms <n> (slow down when Wikipedia rate-limits)
 *
 * Needs `.env.local` with ADMIN_API_KEY and PROD_URL (see docs/guides/content-sweep-plan.md),
 * and AI_INTEGRATIONS_OPENAI_API_KEY. In a Claude Code cloud session both keys are injected by the
 * proxy: use placeholders and set NODE_USE_ENV_PROXY=1.
 *
 * Output (gitignored, files mode 0600) in reports/library-check/<runId>/:
 *   results-WITH-ANSWERS.json  full results, including answers (quotes, sources, other answers).
 *                  Needed to review a run; never show the owner, who also plays
 *   flagged.json  question ids and flag kinds only
 *   summary.md    counts only — safe to show the owner
 */
import { existsSync, readFileSync } from 'fs';
import { chmod, mkdir, readFile, writeFile } from 'fs/promises';
import path from 'path';
import OpenAI from 'openai';

import { EVIDENCE_VERDICT_MODEL, TRIVIA_AI_REQUEST_CONFIG } from '../server/lib/ai-model-config';
import {
  CANDIDATE_THRESHOLD,
  LIBRARY_CHECK_VERSION,
  LIBRARY_DUPLICATE_RESPONSE_FORMAT,
  LIBRARY_DUPLICATE_SYSTEM_PROMPT,
  buildLibraryDuplicateUserMessage,
  checkAnswerShape,
  collectFlags,
  findDuplicateCandidates,
  parseLibraryDuplicateVerdict,
  renderSummary,
  type JudgedPair,
  type LibraryCheckResults,
  type LibraryQuestion,
} from '../server/lib/library-check';
import {
  WIKIPEDIA_USER_AGENT,
  checkQuestionEvidence,
  createEvidenceDeps,
  createWikipediaClient,
  type EvidenceOpenAIClient,
} from '../server/lib/question-evidence';
import { SpendTracker, extractUsage } from '../server/lib/question-eval';

const ROOT = process.cwd();
const REPORTS = path.join(ROOT, 'reports', 'library-check');
const EMBEDDING_MODEL = 'text-embedding-3-small';
/** USD per million tokens; recheck at https://developers.openai.com/api/docs/pricing. */
const EMBEDDING_PRICE_PER_MILLION = 0.02;
/** Defaults suit an unthrottled address; lower them with --concurrency and --wiki-interval-ms. */
const EVIDENCE_CONCURRENCY = 3;
const WIKIPEDIA_INTERVAL_MS = 500;
const JUDGE_CONCURRENCY = 3;
const SAVE_EVERY = 10;
/** Named so nobody opens it by accident: it contains answers. */
const RESULTS_FILE = 'results-WITH-ANSWERS.json';

// ---------------------------------------------------------------------------
// CLI and environment
// ---------------------------------------------------------------------------

function parseFlags(argv: string[]): Map<string, string | true> {
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(token.slice(2), next);
      i++;
    } else {
      flags.set(token.slice(2), true);
    }
  }
  return flags;
}

function loadEnvLocal(): Record<string, string> {
  const envPath = path.join(ROOT, '.env.local');
  if (!existsSync(envPath)) {
    throw new Error(
      'Missing .env.local (ADMIN_API_KEY and PROD_URL). See docs/guides/content-sweep-plan.md.'
    );
  }
  const env: Record<string, string> = {};
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const eq = trimmed.indexOf('=');
    env[trimmed.slice(0, eq).trim()] = trimmed
      .slice(eq + 1)
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

// ---------------------------------------------------------------------------
// Production access: GET only
// ---------------------------------------------------------------------------

interface AdminQuestion extends LibraryQuestion {
  status: string;
}

/**
 * Every approved question. The admin list sorts by createdAt only and most questions share an
 * import timestamp, so one paging pass can repeat or skip rows. Page several ways, merge by id,
 * and stop only once every question (the endpoint's unfiltered total) has been seen.
 */
async function fetchApprovedQuestions(baseUrl: string, apiKey: string): Promise<AdminQuestion[]> {
  const root = baseUrl.replace(/\/$/, '');
  const byId = new Map<string, AdminQuestion>();
  let total = Infinity;
  for (const size of [200, 150, 100, 75, 50, 40, 30, 25, 20, 10]) {
    for (let offset = 0; ; offset += size) {
      let res: Response;
      for (let attempt = 1; ; attempt++) {
        res = await fetch(`${root}/api/admin/questions?status=all&limit=${size}&offset=${offset}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        // The app allows about 100 requests a minute; wait and retry when rate-limited.
        if (res.status !== 429 || attempt >= 8) break;
        const retryAfter = Number(res.headers.get('retry-after'));
        await new Promise((r) => setTimeout(r, retryAfter > 0 ? retryAfter * 1000 : 15_000));
      }
      if (!res.ok) throw new Error(`GET /api/admin/questions returned HTTP ${res.status}`);
      const page = (await res.json()) as { questions: AdminQuestion[]; total: number };
      total = page.total;
      for (const q of page.questions) byId.set(q.id, q);
      if (page.questions.length < size) break;
    }
    if (byId.size >= total) {
      // Sort by id so runs and resumes see a stable order.
      return [...byId.values()]
        .filter((q) => q.status === 'approved')
        .sort((a, b) => a.id.localeCompare(b.id));
    }
  }
  throw new Error(
    `Could only read ${byId.size} of ${total} questions; not checking a partial library.`
  );
}

// ---------------------------------------------------------------------------
// Spend tracking for every OpenAI request
// ---------------------------------------------------------------------------

function installSpendTracking(tracker: SpendTracker): void {
  const originalFetch = globalThis.fetch;
  const prefixes = ['https://api.openai.com/'];
  const customBase = process.env.AI_INTEGRATIONS_OPENAI_BASE_URL?.trim();
  if (customBase) prefixes.push(new URL(customBase).origin + '/');
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!prefixes.some((p) => url.startsWith(p))) return originalFetch(input, init);
    tracker.assertWithinLimit();
    let model = 'unknown';
    try {
      model = (JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model ?? 'unknown';
    } catch {
      // not a JSON body
    }
    const response = await originalFetch(input, init);
    try {
      const usage = extractUsage(await response.clone().json());
      if (usage) {
        if (model.startsWith('text-embedding')) {
          tracker.totalUsd +=
            ((usage.input + usage.output) * EMBEDDING_PRICE_PER_MILLION) / 1_000_000;
          tracker.requests += 1;
        } else {
          tracker.record(model, usage.input, usage.output);
        }
      }
    } catch {
      // error bodies carry no usage
    }
    return response;
  };
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

async function writePrivate(file: string, content: string): Promise<void> {
  await writeFile(file, content, { mode: 0o600 });
  await chmod(file, 0o600);
}

/** The tracker whose spend every checkpoint records (set in main). */
let activeTracker: SpendTracker | null = null;

async function saveResults(runDir: string, results: LibraryCheckResults): Promise<void> {
  // Record spend with every checkpoint, so a resumed run starts from what was really spent.
  if (activeTracker) results.costUsd = activeTracker.totalUsd;
  await writePrivate(path.join(runDir, RESULTS_FILE), JSON.stringify(results, null, 2));
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

async function runEvidence(
  questions: LibraryQuestion[],
  results: LibraryCheckResults,
  runDir: string,
  openai: OpenAI,
  tracker: SpendTracker,
  pacing: { concurrency: number; intervalMs: number }
): Promise<void> {
  // A lookup or model failure ("check_failed") is retried on the next run.
  const todo = questions.filter(
    (q) => !results.evidence[q.id] || results.evidence[q.id].holdReasons.includes('check_failed')
  );
  console.log(
    `Wikipedia check: ${todo.length} to do, ${questions.length - todo.length} already done`
  );
  const deps = createEvidenceDeps({
    openai: openai as unknown as EvidenceOpenAIClient,
    queryConfig: TRIVIA_AI_REQUEST_CONFIG,
    verdictModel: EVIDENCE_VERDICT_MODEL,
    wikipedia: createWikipediaClient({
      userAgent: WIKIPEDIA_USER_AGENT,
      minIntervalMs: pacing.intervalMs,
      // Wikipedia throttles shared cloud addresses; retry patiently rather than hold the question.
      maxAttempts: 8,
    }),
  });
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < todo.length) {
      tracker.assertWithinLimit();
      const q = todo[next++];
      results.evidence[q.id] = await checkQuestionEvidence(
        {
          question: q.question,
          answer: q.answer,
          acceptableAnswers: q.acceptableAnswers ?? [],
          explanation: q.explanation,
          sourceUrl: q.sourceUrl,
        },
        q.category,
        deps
      );
      done++;
      if (done % SAVE_EVERY === 0) {
        await saveResults(runDir, results);
        console.log(`  ${done}/${todo.length} | $${tracker.totalUsd.toFixed(2)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: pacing.concurrency }, worker));
  await saveResults(runDir, results);
}

async function embed(openai: OpenAI, texts: string[]): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += 100) {
    const response = await openai.embeddings.create({
      model: EMBEDDING_MODEL,
      input: texts.slice(i, i + 100),
    });
    vectors.push(...response.data.map((d) => d.embedding));
  }
  return vectors;
}

async function runDuplicates(
  questions: LibraryQuestion[],
  results: LibraryCheckResults,
  runDir: string,
  openai: OpenAI,
  tracker: SpendTracker
): Promise<void> {
  const questionVectors = await embed(
    openai,
    questions.map((q) => q.question)
  );
  const qaVectors = await embed(
    openai,
    questions.map((q) => `${q.question} Answer: ${q.answer}`)
  );
  const candidates = findDuplicateCandidates(questions, {
    question: new Map(questions.map((q, i) => [q.id, questionVectors[i]])),
    questionAndAnswer: new Map(questions.map((q, i) => [q.id, qaVectors[i]])),
  });
  console.log(
    `Duplicates: ${candidates.length} candidate pairs (threshold ${CANDIDATE_THRESHOLD})`
  );
  const byId = new Map(questions.map((q) => [q.id, q]));
  const previous = new Map(results.duplicates.pairs.map((p) => [`${p.a}|${p.b}`, p]));
  const judged: JudgedPair[] = new Array(candidates.length);
  let done = 0;
  // Keep distinct pairs too, so the judge's recall can be spot-checked; unjudged slots are left out.
  const checkpoint = async (status: 'complete' | 'incomplete') => {
    results.duplicates = {
      status,
      candidates: candidates.length,
      pairs: judged.filter((p): p is JudgedPair => p !== undefined),
    };
    await saveResults(runDir, results);
  };
  let next = 0;
  let failures = 0;
  const worker = async () => {
    while (next < candidates.length) {
      const index = next++;
      const pair = candidates[index];
      const prior = previous.get(`${pair.a}|${pair.b}`);
      if (prior?.verdict) {
        judged[index] = { ...pair, verdict: prior.verdict };
        continue;
      }
      try {
        tracker.assertWithinLimit();
        const response = await openai.chat.completions.create({
          ...TRIVIA_AI_REQUEST_CONFIG,
          messages: [
            { role: 'system', content: LIBRARY_DUPLICATE_SYSTEM_PROMPT },
            {
              role: 'user',
              content: buildLibraryDuplicateUserMessage(byId.get(pair.a)!, byId.get(pair.b)!),
            },
          ],
          response_format: LIBRARY_DUPLICATE_RESPONSE_FORMAT,
          max_completion_tokens: 400,
        } as unknown as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming);
        judged[index] = {
          ...pair,
          verdict: parseLibraryDuplicateVerdict(response.choices[0]?.message?.content ?? ''),
        };
        if (++done % SAVE_EVERY === 0) await checkpoint('incomplete');
      } catch (error) {
        if (error instanceof Error && error.name === 'SpendLimitError') throw error;
        // Fixed category only: provider bodies can echo the questions.
        console.error('  duplicate judge call failed; pair left unresolved');
        failures++;
        judged[index] = { ...pair, verdict: null };
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: JUDGE_CONCURRENCY }, worker));
  } catch (error) {
    // Keep every verdict already paid for (for example when the spend cap is reached), so
    // --run can reuse them instead of judging those pairs again.
    await checkpoint('incomplete');
    throw error;
  }
  await checkpoint(failures > 0 ? 'incomplete' : 'complete');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  const env = loadEnvLocal();
  if (!env.ADMIN_API_KEY || !env.PROD_URL)
    throw new Error('.env.local needs ADMIN_API_KEY and PROD_URL.');
  const maxUsd = Number(flags.get('max-usd') ?? 8);
  if (!Number.isFinite(maxUsd) || maxUsd <= 0)
    throw new Error('--max-usd must be a positive number.');

  let questions: LibraryQuestion[] = await fetchApprovedQuestions(env.PROD_URL, env.ADMIN_API_KEY);
  const limit = flags.get('limit');
  if (typeof limit === 'string') questions = questions.slice(0, Number(limit));
  const answerShape = Object.fromEntries(
    questions.flatMap((q) => {
      const flag = checkAnswerShape(q.answer);
      return flag ? [[q.id, flag]] : [];
    })
  );
  console.log(
    `Fetched ${questions.length} approved questions. Answer-shape flags: ${Object.keys(answerShape).length}.`
  );
  if (flags.get('dry-run')) {
    console.log(
      `Dry run: no AI calls. A full run costs about $${(questions.length * 0.005).toFixed(2)} for the Wikipedia check plus under $0.50 for duplicates (cap $${maxUsd.toFixed(2)}).`
    );
    return;
  }
  if (!process.env.AI_INTEGRATIONS_OPENAI_API_KEY) {
    throw new Error(
      'Set AI_INTEGRATIONS_OPENAI_API_KEY (a placeholder when the proxy injects it).'
    );
  }

  const resume = flags.get('run');
  const runId =
    typeof resume === 'string'
      ? path.basename(resume)
      : new Date().toISOString().replace(/[:.]/g, '-');
  const runDir = path.join(REPORTS, runId);
  await mkdir(runDir, { recursive: true, mode: 0o700 });
  // Older runs saved results.json; resume those too.
  const resultsPath =
    [RESULTS_FILE, 'results.json'].map((f) => path.join(runDir, f)).find((f) => existsSync(f)) ??
    path.join(runDir, RESULTS_FILE);
  const results: LibraryCheckResults = existsSync(resultsPath)
    ? (JSON.parse(await readFile(resultsPath, 'utf8')) as LibraryCheckResults)
    : {
        version: LIBRARY_CHECK_VERSION,
        runId,
        createdAt: new Date().toISOString(),
        totalQuestions: 0,
        questionIds: [],
        evidence: {},
        answerShape: {},
        duplicates: { status: 'skipped', candidates: 0, pairs: [] },
        costUsd: 0,
      };
  results.totalQuestions = questions.length;
  results.questionIds = questions.map((q) => q.id);
  results.answerShape = answerShape;

  const tracker = new SpendTracker(maxUsd);
  tracker.totalUsd = results.costUsd;
  activeTracker = tracker;
  installSpendTracking(tracker);
  const openai = new OpenAI({ apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY, maxRetries: 2 });

  try {
    if (!flags.get('skip-duplicates'))
      await runDuplicates(questions, results, runDir, openai, tracker);
    if (!flags.get('skip-evidence'))
      await runEvidence(questions, results, runDir, openai, tracker, {
        concurrency: Number(flags.get('concurrency') ?? EVIDENCE_CONCURRENCY),
        intervalMs: Number(flags.get('wiki-interval-ms') ?? WIKIPEDIA_INTERVAL_MS),
      });
  } finally {
    results.costUsd = tracker.totalUsd;
    await saveResults(runDir, results);
    await writePrivate(
      path.join(runDir, 'flagged.json'),
      JSON.stringify(collectFlags(results), null, 2)
    );
    await writePrivate(path.join(runDir, 'summary.md'), renderSummary(results));
    console.log(`\nRun folder: ${path.relative(ROOT, runDir)}`);
  }
  console.log(renderSummary(results));
}

main().catch((error) => {
  // Message only: never print provider bodies, which can contain questions or answers.
  console.error(error instanceof Error ? error.message : 'Library check failed');
  process.exit(1);
});
