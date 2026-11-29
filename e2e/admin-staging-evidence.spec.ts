import { expect, test, type Page } from '@playwright/test';

// STE-308: the staging review screen shows the Wikipedia check result without spoilers, keeps
// the evidence behind "Reveal answer", and allows one-click promote only for verified questions.
// All data is synthetic and every API call is mocked.

const PASS_ANSWER = 'Glassium';
const HOLD_ANSWER = 'Nobodyx';
const PASS_QUOTE = 'The Zorbleton bridge was built from Glassium in 1850.';
const HOLD_ARTICLE = 'Zorbleton Nobodyx Society';

function stagingQuestion(id: string, answer: string, evidence: unknown) {
  return {
    id,
    category: 'History',
    difficulty: 'Easy',
    question: `Synthetic question ${id}?`,
    answer,
    explanation: 'Synthetic explanation.',
    pillar: 'GlobalEh',
    tags: ['GlobalEh'],
    status: 'pending',
    createdAt: '2026-11-29T00:00:00.000Z',
    aiAnalysis: {
      qaFindings: [],
      factCheck: { verdict: 'pass', confidence: 90, reason: 'Synthetic.' },
      ...(evidence ? { evidence } : {}),
    },
  };
}

const passQuestion = stagingQuestion('q-pass', PASS_ANSWER, {
  decision: 'pass',
  holdReasons: [],
  quote: PASS_QUOTE,
  sourceUrl: 'https://en.wikipedia.org/wiki/Zorbleton',
  articles: [{ title: 'Zorbleton', url: 'https://en.wikipedia.org/wiki/Zorbleton' }],
  otherAnswers: [],
  suggestedAcceptedAnswers: [],
  reason: 'Synthetic.',
});
const holdQuestion = stagingQuestion('q-hold', HOLD_ANSWER, {
  decision: 'hold',
  holdReasons: ['time_sensitive'],
  quote: '',
  sourceUrl: '',
  articles: [{ title: HOLD_ARTICLE, url: 'https://en.wikipedia.org/wiki/Zorbleton_Society' }],
  otherAnswers: [],
  suggestedAcceptedAnswers: ['Nobody X'],
  reason: 'Synthetic.',
});
const uncheckedQuestion = stagingQuestion('q-old', 'Oldanswer', null);

async function mockAdmin(page: Page) {
  await page.route('**/api/auth/user', (route) =>
    route.fulfill({ json: { id: 'admin-user', email: 'admin@example.com' } })
  );
  await page.route('**/api/admin/check', (route) => route.fulfill({ json: { isAdmin: true } }));
  await page.route('**/api/questions**', (route) =>
    route.fulfill({ json: { categories: [], questions: [] } })
  );
  await page.route('**/api/staging', (route) =>
    route.fulfill({ json: [passQuestion, holdQuestion, uncheckedQuestion] })
  );
}

test.describe('staging correctness gate review (STE-308)', () => {
  test('shows the check result without spoilers and keeps evidence behind the reveal', async ({
    page,
  }) => {
    await mockAdmin(page);
    await page.goto('/admin/staging');
    await page.getByTestId('button-refresh-staging').click();

    await expect(page.getByTestId('evidence-status-q-pass')).toHaveText(
      'Verified on Wikipedia: quote confirmed in the article'
    );
    await expect(page.getByTestId('evidence-status-q-hold')).toContainText('Needs a source check');
    await expect(page.getByTestId('evidence-status-q-hold')).toContainText(
      'The claim can change over time'
    );
    await expect(page.getByTestId('evidence-status-q-old')).toContainText('Not checked yet');

    // Nothing answer-bearing is on the page before a reveal.
    for (const secret of [PASS_ANSWER, HOLD_ANSWER, PASS_QUOTE, HOLD_ARTICLE, 'Nobody X']) {
      await expect(page.getByText(secret, { exact: false })).toHaveCount(0);
    }

    await page.getByTestId('button-reveal-answer-q-pass').click();
    await expect(page.getByTestId('evidence-details-q-pass')).toContainText(PASS_QUOTE);
    // Revealing one card does not spoil another.
    await expect(page.getByText(HOLD_ARTICLE, { exact: false })).toHaveCount(0);
  });

  test('held questions cannot be promoted blind; promote all takes only verified ones', async ({
    page,
  }) => {
    await mockAdmin(page);
    let holdPromoteBody: unknown = null;
    await page.route('**/api/staging/q-hold/promote', async (route) => {
      holdPromoteBody = route.request().postDataJSON();
      await route.fulfill({ json: { ...holdQuestion, status: 'approved' } });
    });
    await page.route('**/api/staging/promote-all', (route) =>
      route.fulfill({ json: { count: 1, ids: ['q-pass'], skippedNeedsSourceCheck: 1 } })
    );

    await page.goto('/admin/staging');
    await page.getByTestId('button-refresh-staging').click();

    await expect(page.getByTestId('button-promote-q-pass')).toBeEnabled();
    await expect(page.getByTestId('button-promote-q-hold')).toBeDisabled();
    await expect(page.getByTestId('button-promote-q-old')).toBeDisabled();
    await expect(page.getByTestId('button-promote-all')).toHaveText(/Promote all verified \(1\)/);

    // Reveal the held question: its evidence appears and promote becomes a source-checked promote.
    await page.getByTestId('button-reveal-answer-q-hold').click();
    await expect(page.getByTestId('evidence-details-q-hold')).toContainText(HOLD_ARTICLE);
    await expect(page.getByTestId('evidence-suggested-q-hold')).toContainText('Nobody X');
    await page.getByTestId('button-promote-q-hold').click();
    await expect(page.getByTestId('card-staging-q-hold')).toHaveCount(0);
    expect(holdPromoteBody).toEqual({ sourceChecked: true });

    // Promote all removes only the verified question; the unchecked one stays for review.
    await page.getByTestId('button-promote-all').click();
    await expect(page.getByTestId('card-staging-q-pass')).toHaveCount(0);
    await expect(page.getByTestId('card-staging-q-old')).toBeVisible();
  });
});
