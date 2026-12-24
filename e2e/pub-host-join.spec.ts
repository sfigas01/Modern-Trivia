import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';

// Host setup and joining for pub rooms (STE-338). The pub routes are stubbed, so
// this covers what the pages send and save; the full game is STE-342.

const fixtureData = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/questions.json', import.meta.url)), 'utf8')
);
const CODE = 'ABCD2';
const PLAYER = { playerId: '11111111-1111-4111-8111-111111111111', token: 'test-token' };

async function stubPubRoom(page: Page) {
  await page.route('**/api/questions**', (route) => route.fulfill({ json: fixtureData }));
  // The room page's own requests are never answered, so it can't drop the session.
  await page.route(`**/api/rooms/${CODE}**`, () => {});
  await page.route(`**/api/rooms/${CODE}/**`, () => {});
}

function savedSession(page: Page) {
  return page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? 'null'),
    `trivia:room-session:${CODE}`
  );
}

test('a host sets up a pub room', async ({ page }) => {
  await stubPubRoom(page);
  await page.route('**/api/rooms/pub', (route) =>
    route.fulfill({ json: { code: CODE, ...PLAYER } })
  );

  await page.goto('/host');
  await page.getByRole('button', { name: /^Pub mode/ }).click();
  await page.getByRole('button', { name: '10 questions', exact: true }).click();
  await page.getByRole('button', { name: /^Just run it/ }).click();
  await page.getByTestId('input-nickname').fill('Host');

  const request = page.waitForRequest('**/api/rooms/pub');
  await page.getByTestId('button-create-room').click();
  expect((await request).postDataJSON()).toEqual({
    nickname: 'Host',
    categories: ['All'],
    questionCount: 10,
    hostPlays: false,
  });
  await expect(page).toHaveURL(`/room/${CODE}`);
  expect(await savedSession(page)).toEqual({ code: CODE, ...PLAYER, mode: 'pub' });
});

test('a player joins a pub room from the QR link and gets back to it', async ({ page }) => {
  await stubPubRoom(page);
  await page.route(`**/api/rooms/${CODE}/join`, (route) =>
    route.fulfill({ status: 409, json: { message: 'This is a pub mode room', mode: 'pub' } })
  );
  await page.route(`**/api/rooms/${CODE}/pub/join`, (route) =>
    route.fulfill(
      route.request().postDataJSON().nickname === 'Alex'
        ? { status: 409, json: { message: 'Nickname is already taken' } }
        : { json: { ...PLAYER, snapshot: {} } }
    )
  );

  await page.goto(`/?code=${CODE}`);
  await page.getByTestId('input-nickname').fill('Alex');
  await page.getByTestId('button-join-room').click();
  await expect(page.getByText('Nickname is already taken')).toBeVisible();

  await page.getByTestId('input-nickname').fill('Sam');
  await page.getByTestId('button-join-room').click();
  await expect(page).toHaveURL(`/room/${CODE}`);
  expect(await savedSession(page)).toEqual({ code: CODE, ...PLAYER, mode: 'pub' });

  await page.goto(`/?code=${CODE}`);
  await expect(page).toHaveURL(`/room/${CODE}`);
});
