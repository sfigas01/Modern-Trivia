/**
 * Central model choices for server-side trivia content work.
 *
 * Keep the request options together because GPT-5.4 mini uses the
 * `max_completion_tokens` API and explicit no-reasoning mode for low latency.
 */
export const TRIVIA_AI_REQUEST_CONFIG = {
  model: 'gpt-5.4-mini',
  reasoning_effort: 'none',
} as const;

// Dispute analysis intentionally remains on GPT-4o.
export const DISPUTE_ANALYSIS_MODEL = 'gpt-4o' as const;

/**
 * Question evidence check (STE-306): a cheap model proposes Wikipedia searches, and a stronger
 * model judges the fetched passages. These were the models used in the offline eval (STE-304).
 */
export const EVIDENCE_QUERY_REQUEST_CONFIG = TRIVIA_AI_REQUEST_CONFIG;
export const EVIDENCE_VERDICT_MODEL = 'gpt-6.1-sol' as const;

/**
 * Sourced generation (STE-333, server/lib/guardian-pipeline.ts): a stronger reasoning model plans,
 * writes and reviews questions; the small model above does the research.
 */
export const PIPELINE_WRITER_MODEL = 'gpt-6.2-sol' as const;
export const PIPELINE_RESEARCH_MODEL = TRIVIA_AI_REQUEST_CONFIG.model;
