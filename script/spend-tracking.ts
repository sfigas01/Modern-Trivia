/** Spend cap for scripts that call OpenAI: script/question-eval.ts and script/make-questions.ts. */
import { extractUsage, type SpendTracker } from '../server/lib/question-eval';

/**
 * Wraps global fetch so every OpenAI response, including Guardian's internal calls, is charged to
 * the tracker, and no request is sent once the cap is reached. Must be installed before Guardian
 * creates its client, because the SDK captures the fetch function at construction.
 */
export function installSpendTracking(tracker: SpendTracker): void {
  const originalFetch = globalThis.fetch;
  // Guardian and the verifier honour AI_INTEGRATIONS_OPENAI_BASE_URL, so count that endpoint too.
  const trackedPrefixes = ['https://api.openai.com/'];
  const customBase = process.env.AI_INTEGRATIONS_OPENAI_BASE_URL?.trim();
  if (customBase) {
    try {
      trackedPrefixes.push(new URL(customBase).origin + '/');
    } catch {
      throw new Error(
        'AI_INTEGRATIONS_OPENAI_BASE_URL is not a valid URL, so spend cannot be tracked.'
      );
    }
  }
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!trackedPrefixes.some((p) => url.startsWith(p))) return originalFetch(input, init);
    tracker.assertWithinLimit();
    let model = 'unknown';
    try {
      model = (JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model ?? 'unknown';
    } catch {
      // non-JSON body (not used by these calls)
    }
    const response = await originalFetch(input, init);
    try {
      const usage = extractUsage(await response.clone().json());
      if (usage) tracker.record(model, usage.input, usage.output);
    } catch {
      // error bodies and non-JSON responses carry no usage
    }
    return response;
  };
}
