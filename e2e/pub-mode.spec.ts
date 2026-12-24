import { test, expect, type Browser, type Page } from '@playwright/test';
import { Pool } from 'pg';

import { PUB_MAX_PLAYERS, PUB_QUESTION_COUNT_OPTIONS } from '../shared/models/pub';

// Whole pub games, played in browsers against the real server (STE-342).
//
// Test reports record what was typed and what was on the page, and the owner is a
// player, so games here use made-up questions. Against the preview site, which has
// no database access, they use its real questions: see docs/guides/e2e_testing.md
// for how to keep those answers out of sight.
const IS_DEPLOYED_SITE = !!process.env.PLAYWRIGHT_BASE_URL;
if (IS_DEPLOYED_SITE) test.use({ trace: 'off' });

const QUESTION_COUNT = PUB_QUESTION_COUNT_OPTIONS[0];
const WRONG_ANSWER = 'Xyzzy plugh';
const MAX_POINTS: Record<string, number> = { Easy: 100, Medium: 200, Hard: 300 };

interface BankQuestion {
  question: string;
  answer: string;
  difficulty: string;
}

interface Result {
  points: number;
  seconds: number | null;
}

const CODE_WORDS = 'Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliett'.split(' ');
const MADE_UP_QUESTIONS = CODE_WORDS.map((word, i) => ({
  id: `ste342-pub-${i + 1}`,
  question: `Made-up question ${i + 1}: what is the code word?`,
  answer: word,
  difficulty: Object.keys(MAX_POINTS)[i % 3],
}));

let database: Pool | undefined;

test.beforeAll(async () => {
  if (IS_DEPLOYED_SITE) return;
  database = new Pool({ connectionString: process.env.DATABASE_URL });
  for (const { id, question, answer, difficulty } of MADE_UP_QUESTIONS) {
    // Rejected, so that no other game picks them.
    await database.query(
      `INSERT INTO questions (id, category, difficulty, question, answer, explanation, pillar, status)
       VALUES ($1, 'Technology', $2, $3, $4, 'Made up for a test.', 'GlobalEh', 'rejected')
       ON CONFLICT (id) DO NOTHING`,
      [id, difficulty, question, answer]
    );
  }
});

test.afterAll(async () => {
  await database?.end();
});

/** One game's browsers. They share one internet address, like phones on a pub's Wi-Fi. */
class Pub {
  /** Every request the server refused, apart from those that are part of the design. */
  readonly refused: string[] = [];
  private readonly bank = new Map<string, BankQuestion>();

  private constructor(
    private readonly browser: Browser,
    private readonly address: string,
    readonly host: Page,
    readonly screen: Page,
    readonly code: string
  ) {}

  /** The host sets up a game they only run, and opens the shared screen. */
  static async open(browser: Browser, address: string): Promise<Pub> {
    const context = await browser.newContext({ extraHTTPHeaders: { 'X-Forwarded-For': address } });
    const host = await context.newPage();
    await host.goto('/host');
    await host.getByRole('button', { name: /^Pub mode/ }).click();
    await host.getByRole('button', { name: `${QUESTION_COUNT} questions`, exact: true }).click();
    await host.getByRole('button', { name: /^Just run it/ }).click();
    await host.getByTestId('input-nickname').fill('Quizmaster');
    await host.getByTestId('button-create-room').click();

    const link = host.getByRole('link', { name: 'Open It Here' });
    const code = (await link.getAttribute('href'))!.split('/')[2];
    const opened = context.waitForEvent('page');
    await link.click();
    const pub = new Pub(browser, address, host, await opened, code);
    pub.watch(host);
    pub.watch(pub.screen);

    let questions: BankQuestion[] = MADE_UP_QUESTIONS;
    if (IS_DEPLOYED_SITE) {
      const response = await context.request.get('/api/questions');
      ({ questions } = (await response.json()) as { questions: BankQuestion[] });
    }
    for (const question of questions) pub.bank.set(question.question, question);
    return pub;
  }

  async start(): Promise<void> {
    const started = this.host.waitForResponse((response) => response.url().endsWith('/pub/start'));
    await this.host.getByTestId('button-pub-start').click();
    expect((await started).status()).toBe(200);
    // Swaps the questions before the first one is played. The screens may already show the bank's.
    await database?.query('UPDATE rooms SET question_ids = $1::jsonb WHERE code = $2', [
      JSON.stringify(MADE_UP_QUESTIONS.map(({ id }) => id)),
      this.code,
    ]);
  }

  async newPhone(): Promise<Page> {
    const context = await this.browser.newContext({
      viewport: { width: 390, height: 664 },
      isMobile: true,
      hasTouch: true,
      extraHTTPHeaders: { 'X-Forwarded-For': this.address },
    });
    const page = await context.newPage();
    this.watch(page);
    return page;
  }

  /** Joins as the QR code does. */
  async join(nickname: string): Promise<Page> {
    const page = await this.newPhone();
    await page.goto(`/?code=${this.code}`);
    await page.getByTestId('input-nickname').fill(nickname);
    await page.getByTestId('button-join-room').click();
    await expect(page).toHaveURL(`/room/${this.code}`);
    return page;
  }

  /** Waits for a question to open and looks it up. Never print what this returns. */
  async question(number: number): Promise<BankQuestion> {
    await expect(this.screen.getByText(`Question ${number} of ${QUESTION_COUNT}`)).toBeVisible();
    // After the 10 seconds to read it.
    await expect(this.screen.getByTestId('pub-screen-answered')).toBeVisible({ timeout: 12_000 });
    const text = this.screen.getByRole('region', { name: 'Question' }).getByRole('heading');
    await expect(text).toBeVisible();
    const found = this.bank.get((await text.textContent())!);
    if (!found) throw new Error(`Question ${number} is not in the question bank`);
    return found;
  }

  /** Waits for the reveal, which stays up until the host moves on. */
  async reveal(timeout = 10_000): Promise<void> {
    await expect(this.screen.getByText('Correct answer')).toBeVisible({ timeout });
    // The only way on, so the host mustn't have to scroll to find it.
    await expect(this.host.getByRole('group', { name: 'Host controls' })).toBeInViewport({
      ratio: 1,
    });
  }

  hostButton(name: string) {
    return this.host
      .getByRole('group', { name: 'Host controls' })
      .getByRole('button', { name, exact: true });
  }

  /** Leaves the reveal, and the leaderboard if one follows it, and opens the next question. */
  async moveOn(number: number): Promise<void> {
    await this.hostButton(number < QUESTION_COUNT ? 'Next' : 'Final results').click();
    if (number < QUESTION_COUNT && number % 5 === 0) {
      await expect(
        this.screen.getByText(`${QUESTION_COUNT - number} questions to go`)
      ).toBeVisible();
      await this.hostButton('Skip').click();
    }
    if (number < QUESTION_COUNT) {
      await expect(this.screen.getByText(/^Answer in/)).toBeVisible();
      await this.hostButton('Skip').click();
    }
  }

  private watch(page: Page): void {
    page.on('response', (response) => {
      const status = response.status();
      const { pathname } = new URL(response.url());
      if (status < 400) return;
      // Nobody is signed in, and the join form asks the turn-based game first.
      if (status === 401 && ['/api/auth/user', '/api/admin/check'].includes(pathname)) return;
      if (status === 409 && pathname === `/api/rooms/${this.code}/join`) return;
      this.refused.push(`${status} ${pathname}`);
    });
  }
}

async function lockIn(phone: Page, answer: string): Promise<void> {
  await phone.getByTestId('input-pub-answer').fill(answer);
  const sent = phone.waitForResponse((response) => response.url().endsWith('/pub/answer'));
  await phone.getByTestId('button-pub-lock-in').click();
  expect((await sent).status()).toBe(200);
}

/** What a phone says about its own answer at the reveal. */
async function readResult(phone: Page): Promise<Result> {
  const text = await phone.getByTestId('pub-my-result').innerText();
  const points = /Correct \+(\d+)/i.exec(text);
  const seconds = /Answered in ([\d.]+) s/i.exec(text);
  return {
    points: points ? Number(points[1]) : 0,
    seconds: seconds ? Number(seconds[1]) : null,
  };
}

/** The spec's rule, written out again: full points for 10 s, then down to half at 30 s. */
function expectSpecPoints({ points, seconds }: Result, difficulty: string): void {
  const max = MAX_POINTS[difficulty];
  const late = Math.min(Math.max(seconds! - 10, 0), 20);
  // The phone rounds the time to 0.1 s, which is worth less than a point.
  expect(Math.abs(points - max * (1 - late / 40))).toBeLessThanOrEqual(1.25);
}

/** The final ranking on a page, as nickname and score. */
async function finalScores(page: Page): Promise<[string, number][]> {
  // The reveal before it also shows a ranking, but only the top 5.
  await expect(page.getByTestId('pub-winner')).toBeVisible();
  const rows = page.locator('[data-testid^="pub-standing-"]');
  return rows.evaluateAll((elements) =>
    elements.map((element): [string, number] => [
      element.querySelector('.tc-standing__name')!.firstChild!.textContent!,
      Number(element.querySelector('.tc-standing__score')!.textContent!.replace(/,/g, '')),
    ])
  );
}

const byScore = (totals: Map<string, number>) => Array.from(totals.values()).sort((a, b) => b - a);

test('a full game with a late joiner, a dropped phone and an accepted answer', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const pub = await Pub.open(browser, '198.51.100.41');
  const phones = new Map([['Ana', await pub.join('Ana')]]);

  // Ben types the code instead of scanning it.
  const ben = await pub.newPhone();
  await ben.goto('/join');
  await ben.getByTestId('input-code').fill(pub.code);
  await ben.getByTestId('input-nickname').fill('Ben');
  await ben.getByTestId('button-join-room').click();
  phones.set('Ben', ben);
  await expect(pub.screen.getByText('Players (2/20)')).toBeVisible();

  const totals = new Map([
    ['Ana', 0],
    ['Ben', 0],
    ['Cai', 0],
  ]);
  async function addPoints(): Promise<void> {
    for (const [name, phone] of phones) {
      const { points } = await readResult(phone);
      totals.set(name, totals.get(name)! + points);
    }
  }

  await pub.start();

  await test.step('the host accepts a wrong answer', async () => {
    const { answer, difficulty } = await pub.question(1);
    await lockIn(phones.get('Ana')!, answer);
    await expect(pub.screen.getByTestId('pub-screen-answered')).toHaveText('1 of 2 have answered');
    await expect(phones.get('Ana')!.getByTestId('pub-question-status')).toContainText('Locked in');
    await lockIn(ben, WRONG_ANSWER);

    await pub.reveal();
    await expect(pub.screen.getByText('1 of 2 got it right')).toBeVisible();
    await expect(ben.getByTestId('pub-my-result')).toContainText('Not this time');
    await pub.host.getByRole('button', { name: `Accept ${WRONG_ANSWER}` }).click();
    await expect(pub.screen.getByText('2 of 2 got it right')).toBeVisible();
    await expect(ben.getByTestId('pub-my-result')).toContainText('Correct');
    expectSpecPoints(await readResult(ben), difficulty);
    await addPoints();
    await pub.moveOn(1);
  });

  await test.step('someone joins while a question is open', async () => {
    const { answer } = await pub.question(2);
    const cai = await pub.join('Cai');
    await expect(cai.getByTestId('pub-question-status')).toContainText('from the next question');
    // The question doesn't wait for Cai.
    for (const phone of phones.values()) await lockIn(phone, answer);
    await pub.reveal();
    await addPoints();
    phones.set('Cai', cai);
    await pub.moveOn(2);
  });

  await test.step('a phone drops and comes back through the QR link', async () => {
    const { answer } = await pub.question(3);
    await ben.close();
    await lockIn(phones.get('Ana')!, answer);
    await lockIn(phones.get('Cai')!, answer);
    // Everyone else has answered, but the question waits for Ben.
    await expect(pub.screen.getByTestId('pub-screen-answered')).toHaveText('2 of 3 have answered');

    const reopened = await ben.context().newPage();
    phones.set('Ben', reopened);
    await reopened.goto(`/?code=${pub.code}`);
    await expect(reopened).toHaveURL(`/room/${pub.code}`);
    await lockIn(reopened, answer);
    await pub.reveal();
    await addPoints();
    await pub.moveOn(3);
  });

  for (let number = 4; number <= QUESTION_COUNT; number++) {
    const { answer } = await pub.question(number);
    await lockIn(phones.get('Ana')!, answer);
    await lockIn(phones.get('Ben')!, number % 2 ? answer : WRONG_ANSWER);
    await lockIn(phones.get('Cai')!, answer);
    await pub.reveal();
    await addPoints();
    await pub.moveOn(number);
  }

  for (const page of [pub.screen, pub.host, ...phones.values()]) {
    const scores = await finalScores(page);
    expect(new Map(scores)).toEqual(totals);
    expect(scores.map(([, score]) => score)).toEqual(byScore(totals));
  }
  await expect(pub.screen.getByTestId('pub-winner')).toContainText('Ana');
  expect(pub.refused).toEqual([]);
});

test('20 phones on one address play a whole game without a refused request', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const pub = await Pub.open(browser, '198.51.100.42');
  const names = Array.from({ length: PUB_MAX_PLAYERS }, (_, i) => `Player ${i + 1}`);

  const phones = await Promise.all(names.map((name) => pub.join(name)));
  await expect(
    pub.screen.getByText(`Players (${PUB_MAX_PLAYERS}/${PUB_MAX_PLAYERS})`)
  ).toBeVisible();
  await pub.start();

  const totals = new Map(names.map((name) => [name, 0]));
  const knowsIt = (player: number, number: number) => (player + number) % 4 !== 0;

  for (let number = 1; number <= QUESTION_COUNT; number++) {
    const { answer, difficulty } = await pub.question(number);
    const runsToZero = number === 1;
    await Promise.all(
      phones.map(async (phone, player) => {
        const text = knowsIt(player, number) ? answer : WRONG_ANSWER;
        if (!runsToZero) return lockIn(phone, text);
        // On the first question answers are spread out, one is typed but not sent,
        // and one phone does nothing.
        if (player === PUB_MAX_PLAYERS - 1) return;
        await phone.getByTestId('input-pub-answer').fill(text);
        if (player === PUB_MAX_PLAYERS - 2) return;
        await phone.waitForTimeout(player * 900);
        await lockIn(phone, text);
      })
    );

    await pub.reveal(runsToZero ? 40_000 : 10_000);
    const results = await Promise.all(phones.map(readResult));
    results.forEach((result, player) => {
      const answered = !runsToZero || player < PUB_MAX_PLAYERS - 1;
      if (answered && knowsIt(player, number)) expectSpecPoints(result, difficulty);
      else expect(result.points).toBe(0);
      totals.set(names[player], totals.get(names[player])! + result.points);
    });
    if (runsToZero) {
      expect(results[PUB_MAX_PLAYERS - 2].points).toBe(MAX_POINTS[difficulty] / 2);
    }
    const correct = results.filter(({ points }) => points > 0).length;
    await expect(
      pub.screen.getByText(`${correct} of ${PUB_MAX_PLAYERS} got it right`)
    ).toBeVisible();
    await pub.moveOn(number);
  }

  for (const page of [pub.screen, pub.host, ...phones]) {
    const scores = await finalScores(page);
    expect(new Map(scores)).toEqual(totals);
    expect(scores.map(([, score]) => score)).toEqual(byScore(totals));
  }
  expect(pub.refused).toEqual([]);
});

/** Makes a page's live updates behave as on some iPhones: each waits for the next (STE-345). */
async function holdBackUpdates(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const realFetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await realFetch(...args);
      if (!String(args[0]).endsWith('/pub/stream') || !response.body) return response;
      let held: Uint8Array | undefined;
      const holdOne = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          if (held) controller.enqueue(held);
          held = chunk;
        },
      });
      return new Response(response.body.pipeThrough(holdOne), response);
    };
  });
}

/** Notes when each question first appears on the page. */
async function noteQuestions(page: Page): Promise<void> {
  await page.evaluate(() => {
    const shown: Record<string, number> = {};
    Object.assign(window, { shown });
    new MutationObserver(() => {
      const text = document.querySelector('.tc-question__text, .tc-tv__question-text')?.textContent;
      if (text) shown[text] ??= Date.now();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}

test('every device shows a question together, and the room can play again', async ({ browser }) => {
  test.setTimeout(120_000);
  const pub = await Pub.open(browser, '198.51.100.43');
  const ana = await pub.join('Ana');
  const slow = await pub.newPhone();
  await holdBackUpdates(slow);
  await slow.goto(`/?code=${pub.code}`);
  await slow.getByTestId('input-nickname').fill('Slow');
  await slow.getByTestId('button-join-room').click();
  await expect(slow.getByText('Players (2/20)')).toBeVisible();

  const pages = [pub.screen, pub.host, ana, slow];
  await Promise.all(pages.map(noteQuestions));
  await pub.start();

  for (let number = 1; number <= 3; number++) {
    const { question } = await pub.question(number);
    for (const page of pages) await expect(page.getByText(question)).toBeVisible();
    const times = await Promise.all(
      pages.map((page) =>
        page.evaluate(
          (text) => (window as unknown as { shown: Record<string, number> }).shown[text],
          question
        )
      )
    );
    const spreadMs = Math.max(...times) - Math.min(...times);
    test.info().annotations.push({ type: 'spread', description: `${spreadMs} ms` });
    expect(spreadMs).toBeLessThan(1_000);
    if (number === 3) break;
    await pub.hostButton('Skip').click();
    await expect(pub.screen.getByText('Correct answer')).toBeVisible();
    await pub.moveOn(number);
  }

  await ana.getByRole('button', { name: 'Exit' }).click();
  await ana.getByRole('button', { name: 'Leave game' }).click();
  await ana.getByRole('link', { name: 'Rejoin game' }).click();
  await expect(ana.getByTestId('input-pub-answer')).toBeVisible();

  await pub.host.getByRole('button', { name: 'Exit' }).click();
  await pub.host.getByRole('button', { name: 'End for everyone' }).click();
  for (const page of pages) await expect(page.getByTestId('pub-winner')).toBeVisible();

  // Another game in the same room: nobody already in it has to join again.
  await pub.host.getByRole('button', { name: 'New Game' }).click();
  await pub.host.getByRole('button', { name: 'Sports' }).click();
  await pub.host.getByRole('button', { name: 'Open the Lobby' }).click();
  for (const page of [ana, slow]) await expect(page.getByText(/You’re in!/)).toBeVisible();
  await expect(pub.screen.getByText('10 questions · Sports')).toBeVisible();
  await pub.join('Late');
  await expect(pub.screen.getByText('Players (3/20)')).toBeVisible();
  await pub.start();
  await pub.question(1);
  for (const page of [ana, slow]) await expect(page.getByTestId('input-pub-answer')).toBeVisible();
  expect(pub.refused).toEqual([]);
});
