/**
 * Why the owner rejected or fixed a staged question (STE-326).
 *
 * Shared by the staging routes and the admin review screen. The record is stored with the question
 * in `aiAnalysis.review`, so no migration is needed. Rejecting keeps the row (status `rejected`),
 * so the reason stays with the question.
 *
 * The reasons themselves never reveal an answer. The free-text note may, so it is never shown on
 * a card before the answer is revealed and is left out of the per-topic summary.
 *
 * Nothing here changes generation yet. STE-309 and eval round 6 decide how these feed back.
 */
import { z } from 'zod';

/** One-tap reasons, from the owner's review notes and content strategy section 5. */
export const REVIEW_REASONS = [
  'too_academic',
  'too_obscure',
  'too_vague',
  'duplicate',
  'wrong_or_outdated',
  'multiple_answers',
  'wrong_audience',
  'not_fun',
] as const;

export type ReviewReason = (typeof REVIEW_REASONS)[number];

export const REVIEW_REASON_TEXT: Record<ReviewReason, string> = {
  too_academic: 'Too academic',
  too_obscure: 'Too obscure / niche',
  too_vague: 'Too vague',
  duplicate: 'Duplicate',
  wrong_or_outdated: 'Wrong or out of date',
  multiple_answers: 'More than one right answer',
  wrong_audience: "Doesn't fit the audience",
  not_fun: 'Not fun',
};

export const REVIEW_NOTE_MAX_LENGTH = 1000;

/** Fields of the optional reasons and note sent with a reject or a promote. */
export const reviewFeedbackShape = {
  reasons: z
    .array(z.enum(REVIEW_REASONS))
    .max(REVIEW_REASONS.length)
    .optional()
    .transform((r) => (r ? Array.from(new Set(r)) : [])),
  note: z
    .string()
    .trim()
    .max(REVIEW_NOTE_MAX_LENGTH)
    .optional()
    .transform((n) => (n ? n : undefined)),
};

/** Optional reasons and note sent with a reject or a promote. Both may be left out. */
export const reviewFeedbackSchema = z.object(reviewFeedbackShape).strict();

export type ReviewFeedback = z.infer<typeof reviewFeedbackSchema>;

/** `rejected`: the owner rejected it. `fixed`: the owner promoted it after fixing it. */
export type ReviewAction = 'rejected' | 'fixed';

export interface ReviewRecord {
  action: ReviewAction;
  reasons: ReviewReason[];
  note?: string;
  topic: string;
  reviewedBy: string | null;
  reviewedAt: string;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * The topic a question belongs to: the topic typed when it was generated (stored from STE-326
 * on), or its category for questions staged before that.
 */
export function questionTopic(aiAnalysis: unknown, category: string): string {
  const topic = asObject(aiAnalysis).topic;
  return typeof topic === 'string' && topic.trim() ? topic.trim() : category;
}

export function buildReviewRecord(input: {
  action: ReviewAction;
  feedback: ReviewFeedback;
  aiAnalysis: unknown;
  category: string;
  reviewedBy: string | null;
  now?: Date;
}): ReviewRecord {
  const record: ReviewRecord = {
    action: input.action,
    reasons: input.feedback.reasons,
    topic: questionTopic(input.aiAnalysis, input.category),
    reviewedBy: input.reviewedBy,
    reviewedAt: (input.now ?? new Date()).toISOString(),
  };
  if (input.feedback.note) record.note = input.feedback.note;
  return record;
}

/** Returns `aiAnalysis` with the review record set, keeping everything else. */
export function withReview(aiAnalysis: unknown, review: ReviewRecord): Record<string, unknown> {
  return { ...asObject(aiAnalysis), review };
}

/** Reads a stored review record, keeping only known reasons. Returns null if there is none. */
export function storedReview(aiAnalysis: unknown): ReviewRecord | null {
  const review = asObject(asObject(aiAnalysis).review);
  if (review.action !== 'rejected' && review.action !== 'fixed') return null;
  const reasons = Array.isArray(review.reasons)
    ? review.reasons.filter(
        (r): r is ReviewReason =>
          typeof r === 'string' && (REVIEW_REASONS as readonly string[]).includes(r)
      )
    : [];
  return {
    action: review.action,
    reasons,
    ...(typeof review.note === 'string' ? { note: review.note } : {}),
    topic: typeof review.topic === 'string' ? review.topic : 'Unknown',
    reviewedBy: typeof review.reviewedBy === 'string' ? review.reviewedBy : null,
    reviewedAt: typeof review.reviewedAt === 'string' ? review.reviewedAt : '',
  };
}

/** Per-topic counts. Never includes notes, question text or answers. */
export interface TopicReasonCounts {
  topic: string;
  rejected: number;
  rejectedWithoutReason: number;
  fixed: number;
  rejectedByReason: Record<ReviewReason, number>;
  fixedByReason: Record<ReviewReason, number>;
}

function zeroCounts(): Record<ReviewReason, number> {
  return Object.fromEntries(REVIEW_REASONS.map((r) => [r, 0])) as Record<ReviewReason, number>;
}

/** Counts reasons per topic, most-rejected topic first. */
export function summarizeReviewReasons(aiAnalyses: unknown[]): TopicReasonCounts[] {
  const byTopic = new Map<string, TopicReasonCounts>();
  for (const aiAnalysis of aiAnalyses) {
    const review = storedReview(aiAnalysis);
    if (!review) continue;
    let row = byTopic.get(review.topic);
    if (!row) {
      row = {
        topic: review.topic,
        rejected: 0,
        rejectedWithoutReason: 0,
        fixed: 0,
        rejectedByReason: zeroCounts(),
        fixedByReason: zeroCounts(),
      };
      byTopic.set(review.topic, row);
    }
    if (review.action === 'rejected') {
      row.rejected++;
      if (review.reasons.length === 0) row.rejectedWithoutReason++;
      for (const r of review.reasons) row.rejectedByReason[r]++;
    } else {
      row.fixed++;
      for (const r of review.reasons) row.fixedByReason[r]++;
    }
  }
  return Array.from(byTopic.values()).sort(
    (a, b) => b.rejected - a.rejected || b.fixed - a.fixed || a.topic.localeCompare(b.topic)
  );
}
