/**
 * Question evidence check: the correctness gate (STE-306).
 *
 * Checks a trivia question against English Wikipedia and requires a quote copied word for word
 * from the fetched article, instead of trusting a model's memory:
 *  1. a cheap model proposes Wikipedia searches for the claim;
 *  2. the articles are fetched and the passages related to the question are kept;
 *  3. a strong model returns supported / contradicted / not_found with an exact quote;
 *  4. the quote must appear in the fetched text, or the decision is "hold".
 *
 * Decisions: "pass" (a confirmed quote supports the answer), "fail" (a confirmed quote shows it
 * is wrong), "hold" (no confirmed proof either way, a time-sensitive claim, another valid answer,
 * or the check could not run). Only "pass" may go live without a person checking the source.
 *
 * Evidence from the offline eval (STE-304, rounds 2 and 3): 0 of 17 wrong answers passed, and
 * about 6% of correct answers were held. Guardian's model-memory fact check passed wrong answers
 * in every round.
 *
 * Staging generation runs it on every generated question (STE-308, see
 * server/lib/staging-evidence.ts). Its network and model calls are injected so it can be tested
 * without either.
 */

import type { HoldReason } from '@shared/models/question-evidence';

export const QUESTION_EVIDENCE_VERSION = 'question-evidence-v1' as const;

export type EvidenceVerdict = 'supported' | 'contradicted' | 'not_found';
export type EvidenceDecision = 'pass' | 'fail' | 'hold';

// Hold reasons and their plain-language text live in shared/ so the admin screen can show them.
export { HOLD_REASON_TEXT, type HoldReason } from '@shared/models/question-evidence';

/** The parts of a question the check needs. Structurally compatible with stored questions. */
export interface EvidenceClaim {
  question: string;
  answer: string;
  acceptableAnswers: string[];
  explanation?: string | null;
  sourceUrl?: string | null;
}

/** The parsed model verdict, before policy rules (time sensitivity, other answers) apply. */
export interface ParsedEvidenceVerdict {
  verdict: EvidenceVerdict;
  quote: string;
  url: string;
  quoteVerified: boolean;
  otherAnswers: string[];
  reason: string;
  decision: EvidenceDecision;
}

/** What gets stored with the question (in `aiAnalysis.evidence`). */
export interface QuestionEvidence {
  version: typeof QUESTION_EVIDENCE_VERSION;
  decision: EvidenceDecision;
  verdict: EvidenceVerdict;
  holdReasons: HoldReason[];
  quoteVerified: boolean;
  /** Answer-bearing: show only behind a reveal. */
  quote: string;
  /** Answer-bearing (article titles often name the answer): show only behind a reveal. */
  sourceUrl: string;
  /** Answer-bearing: show only behind a reveal. */
  articles: Array<{ title: string; url: string }>;
  /** Answer-bearing: show only behind a reveal. */
  otherAnswers: string[];
  /**
   * Other answers the source supports that the question does not accept yet, usually alternative
   * spellings. Answer-bearing: offer them behind a reveal as extra accepted answers.
   */
  suggestedAcceptedAnswers: string[];
  timeSensitive: boolean;
  /** Model's one-line reason. May mention the answer: show only behind a reveal. */
  reason: string;
  checkedAt: string;
  models: { query: string; verdict: string };
}

// ---------------------------------------------------------------------------
// Wikipedia helpers
// ---------------------------------------------------------------------------

export const WIKIPEDIA_API = 'https://en.wikipedia.org/w/api.php';
export const WIKIPEDIA_USER_AGENT = 'modern-trivia-question-check/1.0 (automated fact check)';

export function buildWikipediaSearchUrl(query: string, limit: number): string {
  const params = new URLSearchParams({
    action: 'query',
    list: 'search',
    srsearch: query,
    srlimit: String(limit),
    srnamespace: '0',
    format: 'json',
    formatversion: '2',
  });
  return `${WIKIPEDIA_API}?${params.toString()}`;
}

export function buildWikipediaExtractUrl(title: string): string {
  const params = new URLSearchParams({
    action: 'query',
    prop: 'extracts|info',
    inprop: 'url',
    explaintext: '1',
    redirects: '1',
    titles: title,
    format: 'json',
    formatversion: '2',
  });
  return `${WIKIPEDIA_API}?${params.toString()}`;
}

const TRAILING_SECTIONS =
  /\n==+\s*(See also|References|Notes|Citations|Sources|Further reading|External links|Bibliography)\s*==+/i;

/** Drops reference sections and blank runs, then truncates on a paragraph boundary. */
export function cleanWikipediaExtract(text: string, maxChars: number): string {
  const cut = text.search(TRAILING_SECTIONS);
  const body = (cut >= 0 ? text.slice(0, cut) : text).replace(/\n{3,}/g, '\n\n').trim();
  if (body.length <= maxChars) return body;
  const truncated = body.slice(0, maxChars);
  const lastBreak = truncated.lastIndexOf('\n');
  return (lastBreak > maxChars * 0.5 ? truncated.slice(0, lastBreak) : truncated).trim();
}

/** Title of an English Wikipedia article URL, or null for any other URL. */
export function wikipediaTitleFromUrl(url: string | null | undefined): string | null {
  const match = /^https?:\/\/en\.(?:m\.)?wikipedia\.org\/wiki\/([^#?]+)/.exec(url ?? '');
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]).replace(/_/g, ' ');
  } catch {
    return null;
  }
}

const STOPWORDS = new Set(
  'the a an and or of in on at to for from by with which what who whom whose when where why how is was were are be been this that these those its it as into about than then there their his her him she he they them one first name named called known also most more'.split(
    ' '
  )
);

function keywords(text: string): string[] {
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    )
  );
}

/**
 * Keeps the paragraphs most related to the question and answer, in article order, up to
 * maxChars. A paragraph that mentions the answer itself always ranks first.
 */
export function selectPassages(text: string, claim: EvidenceClaim, maxChars: number): string {
  const paragraphs = text
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 40 && !/^=+.*=+$/.test(p));
  const questionWords = keywords(claim.question);
  const answerWords = keywords([claim.answer, ...claim.acceptableAnswers].join(' '));
  const answerPhrase = claim.answer.toLowerCase();
  const scored = paragraphs.map((p, index) => {
    const lower = p.toLowerCase();
    const words = new Set(keywords(p));
    const score =
      (lower.includes(answerPhrase) ? 10 : 0) +
      answerWords.filter((w) => words.has(w)).length * 3 +
      questionWords.filter((w) => words.has(w)).length;
    return { p, index, score };
  });
  const chosen: typeof scored = [];
  let used = 0;
  for (const entry of [...scored].sort((a, b) => b.score - a.score || a.index - b.index)) {
    if (entry.score === 0) break;
    if (used + entry.p.length > maxChars) continue;
    chosen.push(entry);
    used += entry.p.length;
  }
  return chosen
    .sort((a, b) => a.index - b.index)
    .map((c) => c.p)
    .join('\n\n');
}

// ---------------------------------------------------------------------------
// Prompts and parsing
// ---------------------------------------------------------------------------

function claimPayload(theme: string, claim: EvidenceClaim) {
  return {
    theme,
    question: claim.question,
    answer: claim.answer,
    also_accept: claim.acceptableAnswers,
    explanation: claim.explanation ?? '',
  };
}

export function buildEvidenceQueryPrompt(theme: string, claim: EvidenceClaim): string {
  return `A trivia question needs to be fact-checked against English Wikipedia.

${JSON.stringify(claimPayload(theme, claim), null, 2)}

Write up to 2 short Wikipedia search queries (a few words each, like article titles) that would find the article confirming or refuting the answer. Prefer the specific subject of the question over the broad theme.

Return only JSON: { "queries": ["...", "..."] }`;
}

export function parseEvidenceQueries(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as { queries?: unknown };
    return Array.isArray(parsed.queries)
      ? parsed.queries
          .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
          .map((q) => q.trim().slice(0, 120))
          .slice(0, 2)
      : [];
  } catch {
    return [];
  }
}

export function buildEvidenceVerdictPrompt(
  theme: string,
  claim: EvidenceClaim,
  articles: Array<{ title: string; url: string; passages: string }>
): string {
  const evidence = articles
    .map((a, i) => `[Source ${i + 1}] ${a.title}\nURL: ${a.url}\n${a.passages}`)
    .join('\n\n---\n\n');
  return `You are fact-checking a trivia question for a party game. Judge it ONLY against the Wikipedia passages below, not your own memory.

${JSON.stringify(claimPayload(theme, claim), null, 2)}

Passages:
${evidence || '(no passages were found)'}

Decide:
- "supported": a passage states the answer to this exact question, including any premise in the question (dates, places, "first", "Canadian" and so on).
- "contradicted": a passage shows the answer or the question's premise is wrong.
- "not_found": the passages do not settle it either way.

Quote rule: "quote" must be ONE sentence copied exactly, character for character, from the passages above. It is checked by computer; a quote that is not in the passages makes your verdict void. Use "" when the verdict is "not_found".

Also list in "other_answers" any other answers the passages show would also be correct (empty if none).

Return only JSON:
{ "verdict": "supported" | "contradicted" | "not_found", "quote": "...", "url": "the URL of the quoted source", "other_answers": [], "reason": "one short sentence" }`;
}

/** Lowercases and evens out quotes, dashes and spaces so a copied quote can be matched. */
export function normalizeForQuote(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses the strong model's verdict and checks its quote against the fetched passages. Only a
 * quote found in the passages can pass or reject a question; anything else is "hold".
 */
export function parseEvidenceVerdict(raw: string, passagesText: string): ParsedEvidenceVerdict {
  const hold = (reason: string): ParsedEvidenceVerdict => ({
    verdict: 'not_found',
    quote: '',
    url: '',
    quoteVerified: false,
    otherAnswers: [],
    reason,
    decision: 'hold',
  });
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
    );
  } catch {
    return hold('evidence response was not valid JSON');
  }
  const verdictText = String(parsed.verdict ?? '');
  const verdict: EvidenceVerdict =
    verdictText === 'supported' || verdictText === 'contradicted' ? verdictText : 'not_found';
  const quote = typeof parsed.quote === 'string' ? parsed.quote.trim() : '';
  const quoteVerified =
    quote.length >= 12 && normalizeForQuote(passagesText).includes(normalizeForQuote(quote));
  const decision: EvidenceDecision =
    verdict === 'supported' && quoteVerified
      ? 'pass'
      : verdict === 'contradicted' && quoteVerified
        ? 'fail'
        : 'hold';
  return {
    verdict,
    quote,
    url: typeof parsed.url === 'string' ? parsed.url : '',
    quoteVerified,
    otherAnswers: Array.isArray(parsed.other_answers)
      ? parsed.other_answers.filter((a): a is string => typeof a === 'string' && a.trim() !== '')
      : [],
    reason: typeof parsed.reason === 'string' ? parsed.reason : '',
    decision,
  };
}

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

const TIME_SENSITIVE_PATTERNS: RegExp[] = [
  /\b(record|records|all-time|most ever|holds the)\b/i,
  /\b(current|currently|reigning|incumbent|still|now|today|as of)\b/i,
  /\b(latest|newest|most recent|recently|upcoming|scheduled|will be|next)\b/i,
  /\b(first|last) (ever|person|woman|man|canadian|player|team|country|to)\b/i,
  /\b(largest|biggest|tallest|longest|fastest|highest|best-selling|most popular|richest)\b/i,
];

/**
 * True when the claim could change over time or depends on "now": records, superlatives,
 * "current", "first to", upcoming releases, or a year within the last two years. These caused
 * most wrong answers in the eval, and the content strategy asks for a second source for them,
 * so they are held for a person even when a quote supports them.
 */
export function isTimeSensitive(claim: EvidenceClaim, today: Date): boolean {
  const text = `${claim.question} ${claim.answer}`;
  if (TIME_SENSITIVE_PATTERNS.some((pattern) => pattern.test(text))) return true;
  const year = today.getUTCFullYear();
  const years = (text.match(/\b(19|20)\d{2}\b/g) ?? []).map(Number);
  return years.some((y) => y >= year - 2);
}

function normalizeAnswerText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/^(the|a|an)\s+/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Other answers the source supports that the question does not already accept. */
export function unacceptedOtherAnswers(claim: EvidenceClaim, otherAnswers: string[]): string[] {
  const accepted = new Set(
    [claim.answer, ...claim.acceptableAnswers].map(normalizeAnswerText).filter(Boolean)
  );
  return otherAnswers.filter((a) => {
    const key = normalizeAnswerText(a);
    return key !== '' && !accepted.has(key);
  });
}

/**
 * Applies the gate policy to a parsed verdict. A contradiction always fails. A pass becomes a
 * hold when the claim is time-sensitive (unless holdTimeSensitive is false).
 *
 * "Other answers" from the source do not hold a question. Replaying eval rounds 2 and 3 showed
 * the model lists alternative spellings of the same answer there ("Cheops", "Batman TAS"): that
 * rule held 9 correct questions and caught no wrong ones. They are kept as suggested extra
 * accepted answers (`suggestedAcceptedAnswers`) for review instead.
 */
export function decideEvidence(
  claim: EvidenceClaim,
  parsed: ParsedEvidenceVerdict,
  context: { today: Date; articlesFound: number; holdTimeSensitive?: boolean }
): { decision: EvidenceDecision; holdReasons: HoldReason[]; timeSensitive: boolean } {
  const timeSensitive = isTimeSensitive(claim, context.today);
  if (parsed.decision === 'fail') return { decision: 'fail', holdReasons: [], timeSensitive };
  const holdReasons: HoldReason[] = [];
  if (parsed.decision === 'hold') {
    if (context.articlesFound === 0) holdReasons.push('no_articles_found');
    else if (parsed.verdict !== 'not_found' && !parsed.quoteVerified)
      holdReasons.push('quote_not_in_article');
    else holdReasons.push('no_supporting_quote');
  }
  if (timeSensitive && (context.holdTimeSensitive ?? true)) holdReasons.push('time_sensitive');
  return { decision: holdReasons.length > 0 ? 'hold' : 'pass', holdReasons, timeSensitive };
}

// ---------------------------------------------------------------------------
// Running the check
// ---------------------------------------------------------------------------

export interface WikipediaArticle {
  title: string;
  url: string;
  text: string;
}

export interface EvidenceDeps {
  /** Cheap model: returns the raw JSON text for the search-query prompt. */
  proposeQueries(prompt: string): Promise<string>;
  /** Strong model: returns the raw JSON text for the verdict prompt. */
  judgeEvidence(prompt: string): Promise<string>;
  /** Wikipedia search: article titles for a query. */
  searchTitles(query: string, limit: number): Promise<string[]>;
  /** Wikipedia article text, or null when missing. */
  fetchArticle(title: string): Promise<WikipediaArticle | null>;
  now(): Date;
  models: { query: string; verdict: string };
}

export interface EvidenceOptions {
  maxArticles?: number;
  passageChars?: number;
  holdTimeSensitive?: boolean;
}

/**
 * Checks one question. Never throws for a failed lookup or model call: those become a "hold"
 * with reason check_failed, so a question can never pass because the check broke.
 */
export async function checkQuestionEvidence(
  claim: EvidenceClaim,
  theme: string,
  deps: EvidenceDeps,
  options: EvidenceOptions = {}
): Promise<QuestionEvidence> {
  const maxArticles = options.maxArticles ?? 3;
  const passageChars = options.passageChars ?? 2_500;
  const base = {
    version: QUESTION_EVIDENCE_VERSION,
    checkedAt: deps.now().toISOString(),
    models: deps.models,
  };
  try {
    const queries = parseEvidenceQueries(
      await deps.proposeQueries(buildEvidenceQueryPrompt(theme, claim))
    );
    const titles: string[] = [];
    const fromSource = wikipediaTitleFromUrl(claim.sourceUrl);
    if (fromSource) titles.push(fromSource);
    for (const query of queries) titles.push(...(await deps.searchTitles(query, 2)));

    const articles: Array<{ title: string; url: string; passages: string }> = [];
    for (const title of Array.from(new Set(titles))) {
      if (articles.length >= maxArticles) break;
      const article = await deps.fetchArticle(title);
      if (!article || articles.some((a) => a.url === article.url)) continue;
      const passages = selectPassages(article.text, claim, passageChars);
      if (passages) articles.push({ title: article.title, url: article.url, passages });
    }

    const parsed = parseEvidenceVerdict(
      await deps.judgeEvidence(buildEvidenceVerdictPrompt(theme, claim, articles)),
      articles.map((a) => a.passages).join('\n\n')
    );
    const { decision, holdReasons, timeSensitive } = decideEvidence(claim, parsed, {
      today: deps.now(),
      articlesFound: articles.length,
      holdTimeSensitive: options.holdTimeSensitive,
    });
    return {
      ...base,
      decision,
      verdict: parsed.verdict,
      holdReasons,
      quoteVerified: parsed.quoteVerified,
      quote: parsed.quote,
      sourceUrl: parsed.url,
      articles: articles.map(({ title, url }) => ({ title, url })),
      otherAnswers: parsed.otherAnswers,
      suggestedAcceptedAnswers: unacceptedOtherAnswers(claim, parsed.otherAnswers),
      timeSensitive,
      reason: parsed.reason,
    };
  } catch (error) {
    return {
      ...base,
      decision: 'hold',
      verdict: 'not_found',
      holdReasons: ['check_failed'],
      quoteVerified: false,
      quote: '',
      sourceUrl: '',
      articles: [],
      otherAnswers: [],
      suggestedAcceptedAnswers: [],
      timeSensitive: isTimeSensitive(claim, deps.now()),
      reason: `check failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Checks many questions with bounded concurrency (default 3) and returns results in input
 * order. One question at a time takes about 5–8 seconds, so a batch needs a few in flight.
 */
export async function checkQuestionsEvidence(
  items: Array<{ claim: EvidenceClaim; theme: string }>,
  deps: EvidenceDeps,
  options: EvidenceOptions & { concurrency?: number } = {}
): Promise<QuestionEvidence[]> {
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 3));
  const results: QuestionEvidence[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await checkQuestionEvidence(
        items[index].claim,
        items[index].theme,
        deps,
        options
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

// ---------------------------------------------------------------------------
// Wikipedia client (polite, rate-limit aware)
// ---------------------------------------------------------------------------

export interface WikipediaClientOptions {
  fetch?: typeof fetch;
  userAgent?: string;
  /** Minimum gap between requests across all callers (default 300 ms). */
  minIntervalMs?: number;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * Wikimedia personal access token (STE-325). Defaults to `WIKIMEDIA_ACCESS_TOKEN`. When set, it
   * is sent as `Authorization: Bearer` to en.wikipedia.org only. Without it, Wikipedia treats cloud
   * servers as anonymous traffic and throttles them hard. Never log it.
   */
  accessToken?: string;
}

const WIKIPEDIA_HOST = new URL(WIKIPEDIA_API).host;

/**
 * A small MediaWiki client. Requests are spaced out, and 429/5xx responses are retried with
 * Retry-After or exponential backoff, because Wikipedia rate-limits unauthenticated bursts.
 */
export function createWikipediaClient(options: WikipediaClientOptions = {}) {
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const minInterval = options.minIntervalMs ?? 300;
  const maxAttempts = options.maxAttempts ?? 5;
  const baseHeaders: Record<string, string> = {
    'User-Agent': options.userAgent ?? WIKIPEDIA_USER_AGENT,
    Accept: 'application/json',
  };
  const accessToken = (options.accessToken ?? process.env.WIKIMEDIA_ACCESS_TOKEN ?? '').trim();
  // The token goes only to en.wikipedia.org, never to any other host.
  const headersFor = (url: string): Record<string, string> =>
    accessToken && new URL(url).host === WIKIPEDIA_HOST
      ? { ...baseHeaders, Authorization: `Bearer ${accessToken}` }
      : baseHeaders;
  let queue: Promise<void> = Promise.resolve();
  let lastRequestAt = 0;

  const spaced = async () => {
    const turn = queue.then(async () => {
      const wait = lastRequestAt + minInterval - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();
    });
    queue = turn.catch(() => undefined);
    await turn;
  };

  async function getJson(url: string): Promise<unknown> {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await spaced();
      const response = await doFetch(url, { headers: headersFor(url) });
      if (response.status === 429 || response.status >= 500) {
        const retryAfter = Number(response.headers.get('retry-after'));
        await sleep(
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1_000, 30_000)
            : 1_000 * 2 ** attempt
        );
        continue;
      }
      if (!response.ok) throw new Error(`Wikipedia returned HTTP ${response.status}`);
      return response.json();
    }
    throw new Error('Wikipedia kept rate-limiting the request');
  }

  return {
    async searchTitles(query: string, limit: number): Promise<string[]> {
      const data = (await getJson(buildWikipediaSearchUrl(query, limit))) as {
        query?: { search?: Array<{ title?: unknown }> };
      };
      return (data.query?.search ?? [])
        .map((r) => r.title)
        .filter((t): t is string => typeof t === 'string');
    },
    async fetchArticle(title: string): Promise<WikipediaArticle | null> {
      const data = (await getJson(buildWikipediaExtractUrl(title))) as {
        query?: {
          pages?: Array<{ title?: string; extract?: string; fullurl?: string; missing?: boolean }>;
        };
      };
      const page = data.query?.pages?.[0];
      if (!page || page.missing || !page.extract || !page.fullurl) return null;
      return {
        title: page.title ?? title,
        url: page.fullurl,
        text: cleanWikipediaExtract(page.extract, 400_000),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Production dependencies
// ---------------------------------------------------------------------------

/** The two OpenAI SDK calls the check uses, so tests can pass a fake client. */
export interface EvidenceOpenAIClient {
  chat: {
    completions: {
      create(body: Record<string, unknown>): Promise<{
        choices: Array<{ message?: { content?: string | null } }>;
      }>;
    };
  };
  responses: {
    create(body: Record<string, unknown>): Promise<{ output_text?: string | null }>;
  };
}

/**
 * Real dependencies: OpenAI for both model steps and a rate-limit-aware Wikipedia client.
 * `queryConfig` is spread into the chat request (model and reasoning settings).
 */
export function createEvidenceDeps(input: {
  openai: EvidenceOpenAIClient;
  queryConfig: { model: string } & Record<string, unknown>;
  verdictModel: string;
  wikipedia?: ReturnType<typeof createWikipediaClient>;
  now?: () => Date;
}): EvidenceDeps {
  const wikipedia = input.wikipedia ?? createWikipediaClient();
  return {
    async proposeQueries(prompt) {
      const response = await input.openai.chat.completions.create({
        ...input.queryConfig,
        messages: [{ role: 'user', content: prompt }],
        response_format: { type: 'json_object' },
        max_completion_tokens: 300,
      });
      return response.choices[0]?.message?.content ?? '';
    },
    async judgeEvidence(prompt) {
      const response = await input.openai.responses.create({
        model: input.verdictModel,
        reasoning: { effort: 'low' },
        input: prompt,
        text: { format: { type: 'json_object' } },
        max_output_tokens: 2_000,
      });
      return response.output_text ?? '';
    },
    searchTitles: (query, limit) => wikipedia.searchTitles(query, limit),
    fetchArticle: (title) => wikipedia.fetchArticle(title),
    now: input.now ?? (() => new Date()),
    models: { query: input.queryConfig.model, verdict: input.verdictModel },
  };
}
