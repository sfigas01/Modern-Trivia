import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';

// First load from a shared or QR room link (STE-289).

const fixtureData = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/questions.json', import.meta.url)), 'utf8')
) as { questions: Array<{ category: string }>; categories: string[] };

async function trackQuestionBank(page: Page) {
  const requests: string[] = [];
  await page.route('**/api/questions**', async (route) => {
    requests.push(route.request().url());
    await route.fulfill({ status: 200, contentType: 'application/json', json: fixtureData });
  });
  return requests;
}

test.describe('room link first load', () => {
  for (const url of ['/join/ABCD2', '/?code=ABCD2']) {
    test(`${url} opens the join form without the question bank`, async ({ page }) => {
      const requests = await trackQuestionBank(page);

      await page.goto(url);
      await expect(page.getByTestId('input-code')).toHaveValue('ABCD2');
      await page.waitForLoadState('networkidle');
      expect(requests).toEqual([]);

      // Leaving for the home page loads it, and the game page, for a solo game.
      const gamePage = page.waitForRequest(/\/assets\/Game-[^/]*\.js$/);
      await page.evaluate(() => history.pushState(null, '', '/'));
      await gamePage;
      await expect.poll(() => requests.length).toBe(1);
    });
  }

  test('shows the loading screen before any script runs', async ({ page }) => {
    await page.route('**/assets/*.js', () => {
      // Never answered: the script is still downloading.
    });

    await page.goto('/join/ABCD2', { waitUntil: 'commit' });

    await expect(page.getByRole('status')).toContainText('Loading');
    await expect(page.getByText('QUESTLY')).toBeVisible();
  });

  test('the host page still shows how many questions each category has', async ({ page }) => {
    await trackQuestionBank(page);
    const [category] = fixtureData.categories;
    const count = fixtureData.questions.filter((q) => q.category === category).length;

    await page.goto('/host');

    await expect(
      page.getByRole('button', { name: `All (${fixtureData.questions.length})`, exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: `${category} (${count})`, exact: true })
    ).toBeVisible();
  });
});
