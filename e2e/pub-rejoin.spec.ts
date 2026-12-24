import { test, expect } from '@playwright/test';

// "Rejoin game" on the home page for pub rooms (STE-344), against the real server.

test('a player returns to a pub game from the home page while it is on', async ({
  page,
  request,
}) => {
  const created = await request.post('/api/rooms/pub', {
    data: { nickname: 'Host', categories: ['All'], questionCount: 10 },
  });
  const { code, token } = await created.json();
  const hostAction = (action: string, data = {}) =>
    request.post(`/api/rooms/${code}/pub/${action}`, {
      data,
      headers: { 'X-Player-Token': token },
    });
  const rejoin = page.getByTestId('button-rejoin-room');

  await page.goto(`/?code=${code}`);
  await page.getByTestId('input-nickname').fill('Ana');
  await page.getByTestId('button-join-room').click();
  await expect(page).toHaveURL(`/room/${code}`);
  expect((await hostAction('start')).status()).toBe(200);

  await page.goto('/');
  await expect(rejoin).toHaveText(`Rejoin game ${code}`);
  await rejoin.click();
  await expect(page).toHaveURL(`/room/${code}`);

  expect((await hostAction('end')).status()).toBe(200);
  // It isn't offered now, but the join link still leads back for the next game.
  const checked = page.waitForResponse((response) => response.url().endsWith('/pub/stream'));
  await page.goto('/');
  await checked;
  await expect(rejoin).toBeHidden();
  const setup = { categories: ['All'], questionCount: 10 };
  expect((await hostAction('new-game', setup)).status()).toBe(200);
  await page.goto(`/?code=${code}`);
  await expect(page).toHaveURL(`/room/${code}`);
  await expect(page.getByText(/You’re in!/)).toBeVisible();
});
