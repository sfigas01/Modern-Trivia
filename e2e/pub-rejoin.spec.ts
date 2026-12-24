import { test, expect } from '@playwright/test';

// "Rejoin game" on the home page for pub rooms (STE-344), against the real server.

test('a player returns to a pub game from the home page until it ends', async ({
  page,
  request,
}) => {
  const created = await request.post('/api/rooms/pub', {
    data: { nickname: 'Host', categories: ['All'], questionCount: 10 },
  });
  const { code, token } = await created.json();
  const hostAction = (action: string) =>
    request.post(`/api/rooms/${code}/pub/${action}`, {
      data: {},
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
  await page.goto('/');
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), `trivia:room-session:${code}`))
    .toBeNull();
  await expect(rejoin).toBeHidden();
});
