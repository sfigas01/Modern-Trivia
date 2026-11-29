import OpenAI from 'openai';
import { EVIDENCE_QUERY_REQUEST_CONFIG, EVIDENCE_VERDICT_MODEL } from './ai-model-config';
import {
  checkQuestionsEvidence,
  createEvidenceDeps,
  type EvidenceClaim,
  type EvidenceDeps,
  type EvidenceOpenAIClient,
  type HoldReason,
  type QuestionEvidence,
} from './question-evidence';

/**
 * Correctness gate for admin staging (STE-308). Every question Guardian generates for staging is
 * checked against Wikipedia (server/lib/question-evidence.ts) before it is stored:
 *  - pass: staged as normal;
 *  - hold: staged, marked "Needs a source check";
 *  - fail: not staged.
 * The result is stored with the question in `aiAnalysis.evidence`.
 */

/** About 5–8 seconds per question; three in flight keeps a 20-question batch near a minute. */
export const STAGING_EVIDENCE_CONCURRENCY = 3;

let cachedDeps: EvidenceDeps | null = null;

/**
 * Production dependencies, created once so every staging request shares one Wikipedia client and
 * its request spacing. Uses the same OpenAI credentials as Guardian.
 */
export function getStagingEvidenceDeps(): EvidenceDeps {
  if (!cachedDeps) {
    const openai = new OpenAI({
      apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
      baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
    });
    cachedDeps = createEvidenceDeps({
      openai: openai as unknown as EvidenceOpenAIClient,
      queryConfig: EVIDENCE_QUERY_REQUEST_CONFIG,
      verdictModel: EVIDENCE_VERDICT_MODEL,
    });
  }
  return cachedDeps;
}

type GateableQuestion = Pick<EvidenceClaim, 'question' | 'answer'> & {
  id?: string | null;
  acceptableAnswers?: string[] | null;
  explanation?: string | null;
  sourceUrl?: string | null;
  aiAnalysis?: unknown;
};

type WithEvidence<T> = Omit<T, 'aiAnalysis'> & {
  aiAnalysis: Record<string, unknown> & { evidence: QuestionEvidence };
};

/** Spoiler-free summary of a dropped question, safe to log. */
export interface GateDrop {
  id: string | null;
  verdict: QuestionEvidence['verdict'];
  quoteVerified: boolean;
}

/** Spoiler-free summary of a held question, safe to log. */
export interface GateHold {
  id: string | null;
  holdReasons: HoldReason[];
}

export interface StagingGateResult<T> {
  /** Questions to stage (pass and hold), in input order, with `aiAnalysis.evidence` set. */
  staged: Array<WithEvidence<T>>;
  passed: number;
  held: GateHold[];
  failed: GateDrop[];
}

/**
 * Runs the correctness gate on a batch. Never throws for a failed lookup or model call: the
 * evidence module turns those into a "hold" with reason check_failed.
 */
export async function gateStagingQuestions<T extends GateableQuestion>(
  questionsToCheck: T[],
  topic: string,
  deps?: EvidenceDeps
): Promise<StagingGateResult<T>> {
  if (questionsToCheck.length === 0) return { staged: [], passed: 0, held: [], failed: [] };

  const results = await checkQuestionsEvidence(
    questionsToCheck.map((q) => ({
      claim: {
        question: q.question,
        answer: q.answer,
        acceptableAnswers: q.acceptableAnswers ?? [],
        explanation: q.explanation ?? null,
        sourceUrl: q.sourceUrl ?? null,
      },
      theme: topic,
    })),
    deps ?? getStagingEvidenceDeps(),
    { concurrency: STAGING_EVIDENCE_CONCURRENCY }
  );

  const result: StagingGateResult<T> = { staged: [], passed: 0, held: [], failed: [] };
  questionsToCheck.forEach((q, index) => {
    const evidence = results[index];
    const id = q.id ?? null;
    if (evidence.decision === 'fail') {
      result.failed.push({ id, verdict: evidence.verdict, quoteVerified: evidence.quoteVerified });
      return;
    }
    if (evidence.decision === 'pass') result.passed++;
    else result.held.push({ id, holdReasons: evidence.holdReasons });
    const existing =
      q.aiAnalysis && typeof q.aiAnalysis === 'object'
        ? (q.aiAnalysis as Record<string, unknown>)
        : {};
    result.staged.push({ ...q, aiAnalysis: { ...existing, evidence } } as WithEvidence<T>);
  });
  return result;
}
