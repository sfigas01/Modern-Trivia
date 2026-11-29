/**
 * Review status for a staged question's correctness check (STE-306, STE-308).
 *
 * Shared by the staging routes and the admin review screen so both apply the same promote rules:
 * only a question whose stored check decided "pass" can be promoted in one click. A "hold", or a
 * question staged before the check existed ("unchecked"), needs a person to reveal the answer and
 * the evidence and check the source first.
 *
 * Nothing in this file reveals an answer.
 */

/** Why a question is held, in words that do not reveal the answer. */
export type HoldReason =
  | 'no_supporting_quote'
  | 'quote_not_in_article'
  | 'time_sensitive'
  | 'no_articles_found'
  | 'check_failed'
  | 'edited_after_check';

/** Plain-language hold reasons for the review screen. None of them reveals the answer. */
export const HOLD_REASON_TEXT: Record<HoldReason, string> = {
  no_supporting_quote: 'Wikipedia did not confirm the answer.',
  quote_not_in_article: 'The checker quoted text that is not in the article.',
  time_sensitive: 'The claim can change over time (a record, "current", "first", a recent date).',
  no_articles_found: 'No matching Wikipedia article was found.',
  check_failed: 'The check could not run.',
  edited_after_check: 'The question was edited after the Wikipedia check.',
};

/**
 * - `pass`: the check confirmed the answer with a quote. One-click promote is allowed.
 * - `hold`: the check could not confirm it. Promote only after a source check.
 * - `unchecked`: staged before the check existed (no stored evidence). Treated like a hold.
 */
export type StagingEvidenceStatus = 'pass' | 'hold' | 'unchecked';

export const VERIFIED_TEXT = 'Verified on Wikipedia: quote confirmed in the article';
export const NEEDS_SOURCE_CHECK_TEXT = 'Needs a source check';
export const NOT_CHECKED_TEXT = 'Not checked yet';
export const NOT_CHECKED_REASON_TEXT =
  'This question was staged before the Wikipedia check existed.';

function storedEvidence(aiAnalysis: unknown): Record<string, unknown> | null {
  if (!aiAnalysis || typeof aiAnalysis !== 'object') return null;
  const evidence = (aiAnalysis as { evidence?: unknown }).evidence;
  return evidence && typeof evidence === 'object' ? (evidence as Record<string, unknown>) : null;
}

/** Reads the status from a stored `aiAnalysis` value. Anything unrecognised is not a pass. */
export function stagingEvidenceStatus(aiAnalysis: unknown): StagingEvidenceStatus {
  const evidence = storedEvidence(aiAnalysis);
  if (!evidence) return 'unchecked';
  return evidence.decision === 'pass' ? 'pass' : 'hold';
}

/** Hold reasons stored with the question, limited to the known, spoiler-free ones. */
export function storedHoldReasons(aiAnalysis: unknown): HoldReason[] {
  const reasons = storedEvidence(aiAnalysis)?.holdReasons;
  if (!Array.isArray(reasons)) return [];
  return reasons.filter((r): r is HoldReason => typeof r === 'string' && r in HOLD_REASON_TEXT);
}

/** Only a verified question may be promoted without a source check. */
export function requiresSourceCheck(aiAnalysis: unknown): boolean {
  return stagingEvidenceStatus(aiAnalysis) !== 'pass';
}

/** Question fields the check read. Editing any of them makes a stored result out of date. */
export const EVIDENCE_CHECKED_FIELDS = [
  'question',
  'answer',
  'acceptableAnswers',
  'explanation',
  'sourceUrl',
] as const;

/**
 * After an edit to a checked field, the stored result no longer describes the question, so a
 * "pass" must not allow a blind promote. Returns the updated `aiAnalysis` with the decision set
 * to "hold" (reason `edited_after_check`), or null when nothing needs to change. The old evidence
 * is kept for reference behind the reveal.
 */
export function invalidateEvidenceAfterEdit(
  aiAnalysis: unknown,
  changedFields: readonly string[],
  now: Date = new Date()
): Record<string, unknown> | null {
  const evidence = storedEvidence(aiAnalysis);
  if (!evidence) return null;
  const checked: readonly string[] = EVIDENCE_CHECKED_FIELDS;
  if (!changedFields.some((field) => checked.includes(field))) return null;
  const reasons = Array.isArray(evidence.holdReasons) ? evidence.holdReasons : [];
  return {
    ...(aiAnalysis as Record<string, unknown>),
    evidence: {
      ...evidence,
      decision: 'hold',
      holdReasons: reasons.includes('edited_after_check')
        ? reasons
        : [...reasons, 'edited_after_check'],
      editedAfterCheckAt: now.toISOString(),
    },
  };
}
