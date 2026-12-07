import { describe, expect, it } from 'vitest';

import {
  REVIEW_REASONS,
  buildReviewRecord,
  questionTopic,
  reviewFeedbackSchema,
  storedReview,
  summarizeReviewReasons,
  withReview,
} from './review-reasons';

describe('reviewFeedbackSchema (STE-326)', () => {
  it('accepts an empty body: reasons are optional', () => {
    expect(reviewFeedbackSchema.parse({})).toEqual({ reasons: [], note: undefined });
  });

  it('keeps known reasons once each and trims the note', () => {
    expect(
      reviewFeedbackSchema.parse({ reasons: ['too_vague', 'too_vague', 'not_fun'], note: '  hm ' })
    ).toEqual({ reasons: ['too_vague', 'not_fun'], note: 'hm' });
  });

  it('drops a blank note', () => {
    expect(reviewFeedbackSchema.parse({ note: '   ' }).note).toBeUndefined();
  });

  it('rejects unknown reasons, unknown fields and an over-long note', () => {
    expect(reviewFeedbackSchema.safeParse({ reasons: ['boring'] }).success).toBe(false);
    expect(reviewFeedbackSchema.safeParse({ extra: true }).success).toBe(false);
    expect(reviewFeedbackSchema.safeParse({ note: 'x'.repeat(1001) }).success).toBe(false);
  });

  it('lists the eight reasons from the issue', () => {
    expect(REVIEW_REASONS).toHaveLength(8);
  });
});

describe('questionTopic', () => {
  it('uses the stored generation topic, else the category', () => {
    expect(questionTopic({ topic: 'Space' }, 'Science')).toBe('Space');
    expect(questionTopic({ topic: '  ' }, 'Science')).toBe('Science');
    expect(questionTopic(null, 'Science')).toBe('Science');
  });
});

describe('buildReviewRecord and withReview', () => {
  it('records action, reasons, note, topic, reviewer and time, keeping other analysis', () => {
    const aiAnalysis = { topic: 'Space', evidence: { decision: 'pass' } };
    const review = buildReviewRecord({
      action: 'rejected',
      feedback: { reasons: ['too_obscure'], note: 'nobody knows this' },
      aiAnalysis,
      category: 'Science',
      reviewedBy: 'admin-user',
      now: new Date('2026-12-07T00:00:00.000Z'),
    });
    expect(review).toEqual({
      action: 'rejected',
      reasons: ['too_obscure'],
      note: 'nobody knows this',
      topic: 'Space',
      reviewedBy: 'admin-user',
      reviewedAt: '2026-12-07T00:00:00.000Z',
    });
    expect(withReview(aiAnalysis, review)).toEqual({ ...aiAnalysis, review });
  });

  it('leaves the note out when none was given', () => {
    const review = buildReviewRecord({
      action: 'rejected',
      feedback: { reasons: [] },
      aiAnalysis: null,
      category: 'History',
      reviewedBy: null,
    });
    expect(review).not.toHaveProperty('note');
    expect(review.topic).toBe('History');
  });
});

describe('summarizeReviewReasons', () => {
  const review = (action: string, topic: string, reasons: string[], note?: string) => ({
    review: { action, topic, reasons, note, reviewedBy: 'a', reviewedAt: 'now' },
  });

  it('counts rejected and fixed reasons per topic, most rejected first', () => {
    const summary = summarizeReviewReasons([
      review('rejected', 'Space', ['too_vague', 'not_fun']),
      review('rejected', 'Space', ['too_vague']),
      review('rejected', 'Space', []),
      review('fixed', 'Space', ['multiple_answers']),
      review('rejected', 'Hockey', ['duplicate']),
      { evidence: {} },
      null,
      review('rejected', 'Hockey', ['made_up_reason']),
    ]);
    expect(summary.map((t) => t.topic)).toEqual(['Space', 'Hockey']);
    const [space, hockey] = summary;
    expect(space.rejected).toBe(3);
    expect(space.rejectedWithoutReason).toBe(1);
    expect(space.rejectedByReason.too_vague).toBe(2);
    expect(space.rejectedByReason.not_fun).toBe(1);
    expect(space.fixed).toBe(1);
    expect(space.fixedByReason.multiple_answers).toBe(1);
    // An unknown stored reason is ignored, so that reject counts as having none.
    expect(hockey.rejected).toBe(2);
    expect(hockey.rejectedWithoutReason).toBe(1);
  });

  it('never includes notes', () => {
    const summary = summarizeReviewReasons([
      review('rejected', 'Space', ['too_vague'], 'The answer is Secretium'),
    ]);
    expect(JSON.stringify(summary)).not.toContain('Secretium');
  });

  it('ignores a malformed review', () => {
    expect(storedReview({ review: { action: 'deleted' } })).toBeNull();
    expect(summarizeReviewReasons([{ review: 'nope' }])).toEqual([]);
  });
});
