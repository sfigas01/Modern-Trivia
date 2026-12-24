import { test, expect, type Page } from '@playwright/test';

import type { PubSnapshot } from '../shared/models/pub';

// Pub mode's shared screen (STE-340). Fitting is checked with made-up messages,
// because it needs 20 players and the longest text; following a game uses the
// real server.

const CODE = 'WWWWW';
const LONG_NAME = 'W'.repeat(20);
const words = (length: number) => 'Wondering '.repeat(length / 10).trim();

const base = {
  mode: 'pub' as const,
  code: CODE,
  version: 1,
  sentAt: 1_790_000_000_000,
  categories: ['All'] as PubSnapshot['categories'],
  questionCount: 20 as const,
  viewer: null,
  players: Array.from({ length: 20 }, (_, i) => ({
    id: `10000000-0000-4000-8000-0000000000${i + 10}`,
    nickname: LONG_NAME,
    isHost: i === 0,
    presence: 'online' as const,
  })),
};
const timed = {
  ...base,
  questionIndex: 14,
  timer: { remainingMs: 9_000, durationMs: 30_000, paused: true },
};
const question = {
  id: 'q-1',
  question: `${words(300)}?`,
  category: 'History & Geography' as const,
  difficulty: 'Medium' as const,
  maxPoints: 200,
};
const standings = base.players.map(({ id, nickname }, i) => ({
  rank: i + 1,
  playerId: id,
  nickname,
  score: 6_000 - i,
  correctCount: 20,
}));

const FULLEST: PubSnapshot[] = [
  { ...base, step: 'LOBBY' },
  { ...timed, step: 'GET_READY', question },
  { ...timed, step: 'QUESTION', question, answeredCount: 12, lockedIn: null },
  {
    ...base,
    questionIndex: 14,
    step: 'REVEAL',
    question: { ...question, answer: words(60), explanation: words(450) },
    correctPlayerIds: base.players.map(({ id }) => id),
    top: standings.slice(0, 5),
    myResult: null,
    myStanding: null,
    wrongAnswerGroups: null,
  },
  { ...timed, step: 'LEADERBOARD', top: standings.slice(0, 10), myStanding: null },
  { ...base, step: 'FINAL_RESULTS', standings, myStanding: null },
];

async function showOnly(page: Page, snapshot: PubSnapshot) {
  await page.route(`**/api/rooms/${CODE}/pub/stream`, (route) =>
    route.fulfill({
      contentType: 'text/event-stream',
      body: `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
    })
  );
}

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
]) {
  for (const snapshot of FULLEST) {
    test(`${snapshot.step} fits ${viewport.width}×${viewport.height} at its fullest`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await showOnly(page, snapshot);
      await page.goto(`/room/${CODE}/screen`);
      const lastPart = page.locator('main > :last-child');
      await expect(page.locator('main .tc-frame, main .tc-game-over').first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await expect(lastPart).toBeInViewport({ ratio: 1 });

      const problems = await page.evaluate(() => {
        const found: string[] = [];
        const { scrollHeight, clientHeight } = document.documentElement;
        if (scrollHeight > clientHeight)
          found.push(`page is ${scrollHeight - clientHeight}px over`);
        const names = '.tc-player__name, .tc-standing__name';
        for (const el of Array.from(document.querySelectorAll<HTMLElement>(names))) {
          if (el.scrollWidth > el.clientWidth) found.push(`cut off: ${el.textContent}`);
        }
        // Text smaller than this can't be read from across a room.
        const minimumPx = window.innerWidth / 100;
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('main *'))) {
          const hasText = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE);
          const size = parseFloat(getComputedStyle(el).fontSize);
          if (hasText && el.checkVisibility() && !el.closest('svg') && size < minimumPx - 0.1) {
            found.push(`${size}px: ${el.textContent}`);
          }
        }
        return found;
      });
      expect(problems).toEqual([]);
    });
  }
}

test('follows a real game from the host’s lobby to the end', async ({ page, request, context }) => {
  const post = async (path: string, data: object, token?: string) => {
    const response = await request.post(`/api/rooms/${path}`, {
      data,
      headers: token ? { 'X-Player-Token': token } : {},
    });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const host = await post('pub', {
    nickname: 'Hana',
    categories: ['All'],
    questionCount: 10,
    hostPlays: false,
  });
  const { code, token } = host;

  // The host opens it from their lobby.
  await page.goto('/');
  await page.evaluate(
    ([key, session]) => localStorage.setItem(key, session),
    [`trivia:room-session:${code}`, JSON.stringify({ ...host, mode: 'pub' })]
  );
  await page.goto(`/room/${code}`);
  const opened = context.waitForEvent('page');
  await page.getByRole('link', { name: 'Open It Here' }).click();
  const shared = await opened;
  await expect(shared).toHaveURL(`/room/${code}/screen`);
  await expect(shared.getByText('Nobody has joined yet')).toBeVisible();

  await post(`${code}/pub/join`, { nickname: 'Ana' });
  await post(`${code}/pub/join`, { nickname: 'Ben' });
  await expect(shared.getByText('Ben')).toBeVisible();

  await post(`${code}/pub/start`, {}, token);
  await expect(shared.getByText(/^Answer in/)).toBeVisible();
  await post(`${code}/pub/skip`, { step: 'GET_READY', questionIndex: 0 }, token);
  await expect(shared.getByTestId('pub-screen-answered')).toHaveText('0 of 2 have answered');

  await post(`${code}/pub/skip`, { step: 'QUESTION', questionIndex: 0 }, token);
  await expect(shared.getByText('Correct answer')).toBeVisible();
  await expect(shared.getByText(code, { exact: true })).toBeVisible();

  await post(`${code}/pub/end`, {}, token);
  await expect(shared.getByTestId('pub-winner')).toHaveText('The game ended without a winner');
});
