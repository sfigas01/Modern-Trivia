import { expect, test, type Page } from '@playwright/test';

// STE-326: the owner can reject with one-tap reasons and an optional note, reject with no reason
// in one click, record reasons on a promote after a fix, and see reason counts per topic.
// All data is synthetic and every API call is mocked.

const ANSWER = 'Glassium';

function stagingQuestion(id: string) {
  return {
    id,
    category: 'History',
    difficulty: 'Easy',
    question: `Synthetic question ${id}?`,
    answer: ANSWER,
    explanation: 'Synthetic explanation.',
    pillar: 'GlobalEh',
    tags: ['GlobalEh'],
    status: 'pending',
    createdAt: '2026-12-07T00:00:00.000Z',
    aiAnalysis: {
      topic: 'Zorbleton',
      qaFindings: [],
      factCheck: { verdict: 'pass', confidence: 90, reason: 'Synthetic.' },
      evidence: { decision: 'pass', holdReasons: [], quote: `Built from ${ANSWER}.` },
    },
  };
}

const zeroCounts = {
  too_academic: 0,
  too_obscure: 0,
  too_vague: 0,
  duplicate: 0,
  wrong_or_outdated: 0,
  multiple_answers: 0,
  wrong_audience: 0,
  not_fun: 0,
};

async function mockAdmin(page: Page) {
  await page.route('**/api/auth/user', (route) =>
    route.fulfill({ json: { id: 'admin-user', email: 'admin@example.com' } })
  );
  await page.route('**/api/admin/check', (route) => route.fulfill({ json: { isAdmin: true } }));
  await page.route('**/api/questions**', (route) =>
    route.fulfill({ json: { categories: [], questions: [] } })
  );
  await page.route('**/api/staging', (route) =>
    route.fulfill({
      json: [stagingQuestion('q-plain'), stagingQuestion('q-reason'), stagingQuestion('q-fix')],
    })
  );
}

test.describe('staging review reasons (STE-326)', () => {
  test('reject with and without a reason, and promote after a fix', async ({ page }) => {
    await mockAdmin(page);
    const bodies: Record<string, string | null> = {};
    for (const id of ['q-plain', 'q-reason']) {
      await page.route(`**/api/staging/${id}/reject`, async (route) => {
        bodies[id] = route.request().postData();
        await route.fulfill({ json: { id, status: 'rejected' } });
      });
    }
    await page.route('**/api/staging/q-fix/promote', async (route) => {
      bodies['q-fix'] = route.request().postData();
      await route.fulfill({ json: { id: 'q-fix', status: 'approved' } });
    });

    await page.goto('/admin/staging');
    await page.getByTestId('button-refresh-staging').click();

    // Reasons are shown on each card without revealing the answer.
    await expect(page.getByTestId('reason-too_vague-q-plain')).toHaveText('Too vague');
    await expect(page.getByText(ANSWER, { exact: false })).toHaveCount(0);

    // One click, no reason: rejects with no body.
    await page.getByTestId('button-reject-q-plain').click();
    await expect(page.getByTestId('card-staging-q-plain')).toHaveCount(0);
    expect(bodies['q-plain']).toBeNull();

    // Pick reasons and add a note, then reject.
    await page.getByTestId('reason-too_obscure-q-reason').click();
    await page.getByTestId('reason-not_fun-q-reason').click();
    await expect(page.getByTestId('reason-not_fun-q-reason')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await page.getByTestId('button-add-note-q-reason').click();
    await page.getByTestId('input-review-note-q-reason').fill('Nobody has heard of this.');
    await page.getByTestId('button-reject-q-reason').click();
    await expect(page.getByTestId('card-staging-q-reason')).toHaveCount(0);
    expect(JSON.parse(bodies['q-reason'] ?? '{}')).toEqual({
      reasons: ['too_obscure', 'not_fun'],
      note: 'Nobody has heard of this.',
    });

    // A reason on a verified question turns Promote into a promote after a fix.
    await page.getByTestId('reason-multiple_answers-q-fix').click();
    await expect(page.getByTestId('button-promote-q-fix')).toHaveText(/Fixed: promote/);
    await page.getByTestId('button-promote-q-fix').click();
    await expect(page.getByTestId('card-staging-q-fix')).toHaveCount(0);
    expect(JSON.parse(bodies['q-fix'] ?? '{}')).toEqual({ reasons: ['multiple_answers'] });
  });

  test('shows reason counts per topic', async ({ page }) => {
    await mockAdmin(page);
    await page.route('**/api/staging/review-reasons', (route) =>
      route.fulfill({
        json: {
          topics: [
            {
              topic: 'Zorbleton',
              rejected: 3,
              rejectedWithoutReason: 1,
              fixed: 1,
              rejectedByReason: { ...zeroCounts, too_vague: 2, not_fun: 1 },
              fixedByReason: { ...zeroCounts, multiple_answers: 1 },
            },
          ],
        },
      })
    );

    await page.goto('/admin/staging');
    await page.getByTestId('button-load-review-reasons').click();

    const topic = page.getByTestId('review-reasons-topic-Zorbleton');
    await expect(topic).toContainText('3 rejected (1 with no reason) · 1 fixed');
    await expect(page.getByTestId('review-reason-count-Zorbleton-too_vague')).toHaveText(
      'Too vague: 2'
    );
    await expect(page.getByTestId('review-reason-count-Zorbleton-not_fun')).toHaveText(
      'Not fun: 1'
    );
    await expect(topic).toContainText('Fixed before promoting: More than one right answer 1');
  });
});
