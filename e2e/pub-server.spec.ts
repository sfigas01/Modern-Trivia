import { test, expect, type APIRequestContext } from '@playwright/test';

import type { PubSnapshot } from '../shared/models/pub';

// Pub mode's server, played over HTTP against the real app and database (STE-341).
// It calls every pub route. Rules and edge cases are in
// server/routes.pub.postgres.test.ts, which CI can't run.

/** Reads a live stream, which Playwright's own requests can't do. */
async function watch(url: string, token?: string) {
  const response = await fetch(url, { headers: token ? { 'X-Player-Token': token } : {} });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  const watcher = { raw: '', closed: false, stop: () => reader.cancel() };
  void (async () => {
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      watcher.raw += decoder.decode(value, { stream: true });
    }
    watcher.closed = true;
  })().catch(() => {
    watcher.closed = true;
  });
  const latest = (): PubSnapshot | null => {
    const messages = watcher.raw.split('\n\n').slice(0, -1);
    const last = messages.filter((message) => message.startsWith('event: snapshot')).at(-1);
    return last ? JSON.parse(last.slice(last.indexOf('data: ') + 'data: '.length)) : null;
  };
  return Object.assign(watcher, { latest });
}

function pubApi(request: APIRequestContext) {
  return async (path: string, data: object, token?: string) => {
    const response = await request.post(`/api/rooms/${path}`, {
      data,
      headers: token ? { 'X-Player-Token': token } : {},
    });
    return { status: response.status(), body: await response.json() };
  };
}

test('plays a pub game through every server route', async ({ request, baseURL }) => {
  const post = pubApi(request);

  const created = await post('pub', { nickname: 'Host', categories: ['All'], questionCount: 10 });
  expect(created.status).toBe(201);
  const { code, token: hostToken } = created.body;
  const ana = await post(`${code}/pub/join`, { nickname: 'Ana' });
  const rude = await post(`${code}/pub/join`, { nickname: 'Rude' });
  expect([ana.status, rude.status]).toEqual([200, 200]);

  // The older game's routes refuse this room.
  expect(await post(`${code}/join`, { nickname: 'Ben' })).toMatchObject({
    status: 409,
    body: { mode: 'pub' },
  });

  const streamUrl = `${baseURL}/api/rooms/${code}/pub/stream`;
  const screen = await watch(streamUrl);
  const hostPhone = await watch(streamUrl, hostToken);
  const anaPhone = await watch(streamUrl, ana.body.token);
  const rudePhone = await watch(streamUrl, rude.body.token);
  await expect.poll(() => screen.latest()?.players.length).toBe(3);

  const removed = await post(
    `${code}/pub/remove-player`,
    { playerId: rude.body.playerId },
    hostToken
  );
  expect(removed.status).toBe(200);
  await expect.poll(() => rudePhone.closed).toBe(true);

  expect((await post(`${code}/pub/start`, {}, hostToken)).body.snapshot.step).toBe('GET_READY');
  // Nobody touches it: the server's clock opens the question to answers after 10 seconds.
  await expect.poll(() => screen.latest()?.step, { timeout: 12_000 }).toBe('QUESTION');

  const paused = await post(`${code}/pub/pause`, { paused: true }, hostToken);
  expect(paused.body.snapshot.timer.paused).toBe(true);
  await post(`${code}/pub/pause`, { paused: false }, hostToken);

  const open = screen.latest()!;
  if (open.step !== 'QUESTION') throw new Error(`Unexpected step ${open.step}`);
  const answer = { questionId: open.question.id, answer: 'Xyzzy plugh' };
  expect((await post(`${code}/pub/answer`, answer, ana.body.token)).body).toEqual({
    lockedIn: true,
  });
  for (const viewer of [screen, hostPhone, anaPhone]) {
    expect(viewer.raw).not.toMatch(/"(answer|explanation|verdict|score|correctPlayerIds)"/);
  }

  // Everyone connected has answered, so the reveal comes early.
  await post(`${code}/pub/answer`, answer, hostToken);
  await expect.poll(() => anaPhone.latest()?.step).toBe('REVEAL');
  const accepted = await post(`${code}/pub/accept-answer`, answer, hostToken);
  expect(accepted.body.snapshot.correctPlayerIds).toHaveLength(2);
  expect(accepted.body.snapshot.wrongAnswerGroups).toEqual([]);

  const skipped = await post(`${code}/pub/skip`, { step: 'REVEAL', questionIndex: 0 }, hostToken);
  expect(skipped.body.snapshot).toMatchObject({ step: 'GET_READY', questionIndex: 1 });

  const ended = await post(`${code}/pub/end`, {}, hostToken);
  expect(ended.body.snapshot).toMatchObject({
    step: 'FINAL_RESULTS',
    standings: [{ correctCount: 1 }, { correctCount: 1 }],
  });
  await expect.poll(() => screen.latest()?.step).toBe('FINAL_RESULTS');

  const setup = { categories: ['Sports'], questionCount: 20 };
  const again = await post(`${code}/pub/new-game`, setup, hostToken);
  expect(again.body.snapshot).toMatchObject({ step: 'LOBBY', ...setup });
  await expect.poll(() => anaPhone.latest()?.step).toBe('LOBBY');
  for (const viewer of [screen, hostPhone, anaPhone]) await viewer.stop();
});
