import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import { promisify } from 'node:util';

import express from 'express';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { PubSnapshot, PubStep } from '@shared/models/pub';

import type { PubClock } from './lib/pub-clock';

// Plays pub games over HTTP against a real database. Each run makes and drops its
// own database, so the URL only has to allow that. CI runs the shorter
// e2e/pub-server.spec.ts instead.
const adminUrl = process.env.THEME_RELIABILITY_MIGRATION_TEST_DATABASE_URL;

const ANSWER = 'Zanzibar';
const EXPLANATION = 'Explained by the secret sentence.';

type Json = Record<string, any>;

interface Reply {
  status: number;
  body: Json;
}

interface Player {
  playerId: string;
  token: string;
}

describe.runIf(Boolean(adminUrl))('pub mode on PostgreSQL', () => {
  const databaseName = `pub_mode_${randomUUID().replaceAll('-', '')}`;
  let admin: pg.Client;
  let pool: pg.Pool;
  let servers: { server: Server; clock: PubClock; url: string }[] = [];
  let watchers: Watcher[] = [];

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${databaseName}`;
    process.env.DATABASE_URL = url.toString();

    await promisify(execFile)('npx', ['tsx', 'script/bootstrap-db.ts'], { env: process.env });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    ({ pool } = await import('./db'));
    const { runMigrations } = await import('./lib/migrate');
    await runMigrations();
    await pool.query(
      `INSERT INTO questions (id, category, difficulty, question, answer, explanation, pillar, status)
       SELECT 'q-' || n, 'Sports', 'Medium', 'Question ' || n || '?', $1, $2, 'GlobalEh', 'approved'
       FROM generate_series(1, 40) n`,
      [ANSWER, EXPLANATION]
    );
  }, 60_000);

  afterEach(async () => {
    for (const watcher of watchers) watcher.stop();
    for (const { clock, server } of servers) {
      await clock.stop();
      server.closeAllConnections();
      server.close();
    }
    watchers = [];
    servers = [];
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await admin?.end();
  });

  async function startServer(): Promise<string> {
    const { PubClock } = await import('./lib/pub-clock');
    const { registerPubRoutes } = await import('./routes.pub');
    const { registerRoomRoutes } = await import('./routes.rooms');
    const app = express();
    app.use(express.json());
    const clock = new PubClock();
    registerRoomRoutes(app);
    registerPubRoutes(app, clock);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    clock.start();
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    servers.push({ server, clock, url });
    return url;
  }

  async function post(path: string, body: Json, token?: string, url = servers[0].url) {
    const response = await fetch(`${url}/api/rooms/${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'X-Player-Token': token } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Json } satisfies Reply;
  }

  class Watcher {
    readonly snapshots: PubSnapshot[] = [];
    raw = '';
    ended = false;
    private readonly controller = new AbortController();

    constructor(
      readonly code: string,
      readonly token?: string,
      readonly url = servers[0].url
    ) {
      watchers.push(this);
    }

    async open(): Promise<this> {
      const response = await fetch(`${this.url}/api/rooms/${this.code}/pub/stream`, {
        headers: this.token ? { 'X-Player-Token': this.token } : {},
        signal: this.controller.signal,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/event-stream');
      void this.read(response.body!).catch(() => {
        this.ended = true;
      });
      await vi.waitFor(() => expect(this.snapshots.length).toBeGreaterThan(0));
      return this;
    }

    private async read(body: ReadableStream<Uint8Array>) {
      const decoder = new TextDecoder();
      let pending = '';
      const reader = body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        this.raw += text;
        pending += text;
        const messages = pending.split('\n\n');
        pending = messages.pop()!;
        for (const message of messages) {
          if (message.startsWith(':')) continue;
          const [event, data] = message.split('\n');
          expect(event).toBe('event: snapshot');
          this.snapshots.push(JSON.parse(data.slice('data: '.length)));
        }
      }
      this.ended = true;
    }

    get last(): any {
      return this.snapshots.at(-1);
    }

    async waitFor(step: PubStep, questionIndex?: number, timeout = 2_000): Promise<any> {
      await vi.waitFor(
        () => {
          expect(this.last.step).toBe(step);
          if (questionIndex !== undefined) expect(this.last.questionIndex).toBe(questionIndex);
        },
        { timeout, interval: 10 }
      );
      return this.last;
    }

    stop() {
      this.controller.abort();
    }
  }

  async function createGame(names: string[], options: Json = {}) {
    const created = await post('pub', {
      nickname: 'Host',
      categories: ['All'],
      questionCount: 10,
      ...options,
    });
    expect(created.status).toBe(201);
    const { code } = created.body;
    const players: Player[] = [];
    for (const nickname of names) {
      const joined = await post(`${code}/pub/join`, { nickname });
      expect(joined.status).toBe(200);
      players.push(joined.body as Player);
    }
    return { code: code as string, host: created.body as Player, players };
  }

  /** Skips to an open question. */
  async function openQuestion(code: string, host: Player, questionIndex = 0) {
    const reply = await post(
      `${code}/pub/skip`,
      { step: 'GET_READY', questionIndex },
      host.token,
      servers.at(-1)!.url
    );
    expect(reply.status).toBe(200);
    expect(reply.body.snapshot.step).toBe('QUESTION');
    return reply.body.snapshot;
  }

  const expireStep = (code: string, msAgo = 0) =>
    pool.query(
      `UPDATE pub_games SET step_deadline_at = now() - $2 * interval '1 millisecond'
       WHERE room_id = (SELECT id FROM rooms WHERE code = $1)`,
      [code, msAgo]
    );

  it('plays a question from the lobby to the reveal without leaking the answer', async () => {
    await startServer();
    const { code, host, players } = await createGame(['Ana', 'Ben']);
    const [ana, ben] = players;
    const screen = await new Watcher(code).open();
    const hostPhone = await new Watcher(code, host.token).open();
    const anaPhone = await new Watcher(code, ana.token).open();
    await new Watcher(code, ben.token).open();

    expect(screen.last).toMatchObject({ step: 'LOBBY', viewer: null });
    await vi.waitFor(() =>
      expect(screen.last.players.map((p: Json) => [p.nickname, p.presence])).toEqual([
        ['Host', 'online'],
        ['Ana', 'online'],
        ['Ben', 'online'],
      ])
    );

    expect((await post(`${code}/pub/start`, {}, ana.token)).status).toBe(403);
    const started = await post(`${code}/pub/start`, {}, host.token);
    expect(started.body.snapshot).toMatchObject({
      step: 'GET_READY',
      questionIndex: 0,
      question: { category: 'Sports', difficulty: 'Medium', maxPoints: 200 },
    });
    expect((await post(`${code}/pub/start`, {}, host.token)).status).toBe(409);

    const { question } = await openQuestion(code, host);
    const answer = (token: string, text: string) =>
      post(`${code}/pub/answer`, { questionId: question.id, answer: text }, token);
    expect(await answer(ana.token, 'wrong')).toEqual({ status: 200, body: { lockedIn: true } });
    expect(await answer(ben.token, ANSWER)).toEqual({ status: 200, body: { lockedIn: true } });
    expect((await answer(ana.token, ANSWER)).status).toBe(409);
    expect(
      (await post(`${code}/pub/answer`, { questionId: 'q-other', answer: 'x' }, host.token)).status
    ).toBe(409);

    await vi.waitFor(() => expect(anaPhone.last.answeredCount).toBe(2));
    expect(anaPhone.last.lockedIn).toBe(true);
    expect(hostPhone.last.lockedIn).toBe(false);
    for (const watcher of watchers) {
      expect(watcher.raw).not.toMatch(new RegExp(`${ANSWER}|secret|CORRECT|wrong|score|points"`));
    }

    // Everyone connected has now answered, so the question ends early.
    await answer(host.token, 'Wrong!');
    await hostPhone.waitFor('REVEAL', 0);
    expect(hostPhone.last).toMatchObject({
      question: { answer: ANSWER, explanation: EXPLANATION },
      correctPlayerIds: [ben.playerId],
      wrongAnswerGroups: [{ answer: 'wrong', playerIds: [ana.playerId, host.playerId] }],
    });
    await anaPhone.waitFor('REVEAL', 0);
    expect(anaPhone.last).toMatchObject({
      myResult: { submittedAnswer: 'wrong', verdict: 'INCORRECT', points: 0 },
      wrongAnswerGroups: null,
    });

    const accept = () =>
      post(`${code}/pub/accept-answer`, { questionId: question.id, answer: 'WRONG' }, host.token);
    const accepted = await accept();
    expect(accepted.body.snapshot.correctPlayerIds).toHaveLength(3);
    expect(accepted.body.snapshot.wrongAnswerGroups).toEqual([]);
    await vi.waitFor(() =>
      expect(anaPhone.last.myResult).toMatchObject({ verdict: 'CORRECT', points: 200 })
    );
    expect((await accept()).status).toBe(200);
    const { rows } = await pool.query(`SELECT * FROM disputes WHERE room_code = $1`, [code]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      question_id: question.id,
      submitted_answer: 'wrong',
      team_name: 'Ana',
      status: 'pending',
      outcome: 'approved',
      final_points_delta: 200,
    });
    expect(rows[0].team_explanation).toContain('Ana, Host');
  });

  it('runs on its own clock, and every 5th question adds a leaderboard', async () => {
    await startServer();
    const { code, host } = await createGame(['Ana']);
    const screen = await new Watcher(code).open();
    await post(`${code}/pub/start`, {}, host.token);

    // Time to read the question passes without anyone doing anything.
    expect((await screen.waitFor('GET_READY', 0)).question.question).toBeTruthy();
    await expireStep(code);
    await servers[0].clock.update((await roomIdOf(code))!);
    await screen.waitFor('QUESTION', 0);

    for (let index = 0; index < 5; index++) {
      if (index > 0) await openQuestion(code, host, index);
      for (const step of ['QUESTION', 'REVEAL']) {
        const reply = await post(`${code}/pub/skip`, { step, questionIndex: index }, host.token);
        expect(reply.status).toBe(200);
      }
      // A second tap must not skip the next step too.
      const repeat = await post(
        `${code}/pub/skip`,
        { step: 'REVEAL', questionIndex: index },
        host.token
      );
      expect(repeat.status).toBe(409);
    }
    expect(await screen.waitFor('LEADERBOARD', 4)).toMatchObject({
      top: [
        { nickname: 'Host', rank: 1 },
        { nickname: 'Ana', rank: 1 },
      ],
      myStanding: null,
    });
  });

  it('lets people join mid-question, starting with the next one', async () => {
    await startServer();
    const { code, host, players } = await createGame(['Ana']);
    await new Watcher(code, host.token).open();
    await new Watcher(code, players[0].token).open();
    await post(`${code}/pub/start`, {}, host.token);
    const { question } = await openQuestion(code, host);

    const joined = await post(`${code}/pub/join`, { nickname: 'Late' });
    expect(joined.body.snapshot).toMatchObject({
      step: 'QUESTION',
      lockedIn: null,
      viewer: { isPlaying: true, isHost: false },
    });
    const late = await new Watcher(code, joined.body.token).open();
    const body = { questionId: question.id, answer: ANSWER };
    expect(await post(`${code}/pub/answer`, body, joined.body.token)).toMatchObject({
      status: 409,
      body: { message: 'You can answer from the next question' },
    });

    // Nobody waits for the late player on this question.
    await post(`${code}/pub/answer`, body, host.token);
    await post(`${code}/pub/answer`, body, players[0].token);
    await late.waitFor('REVEAL', 0);
    expect(late.last).toMatchObject({ myResult: null, myStanding: { rank: 3, score: 0 } });

    await post(`${code}/pub/skip`, { step: 'REVEAL', questionIndex: 0 }, host.token);
    await openQuestion(code, host, 1);
    await late.waitFor('QUESTION', 1);
    expect(late.last.lockedIn).toBe(false);
  });

  it('pauses, resumes and refuses answers while paused', async () => {
    await startServer();
    const { code, host, players } = await createGame(['Ana']);
    const pause = (paused: boolean) => post(`${code}/pub/pause`, { paused }, host.token);
    expect((await pause(true)).status).toBe(409);
    await post(`${code}/pub/start`, {}, host.token);
    const { question } = await openQuestion(code, host);

    const paused = await pause(true);
    expect(paused.body.snapshot.timer).toMatchObject({ paused: true });
    const again = await pause(true);
    expect(again.body.snapshot).toMatchObject({
      version: paused.body.snapshot.version,
      timer: paused.body.snapshot.timer,
    });
    const body = { questionId: question.id, answer: ANSWER };
    expect((await post(`${code}/pub/answer`, body, players[0].token)).status).toBe(409);

    expect((await pause(false)).body.snapshot.timer).toMatchObject({ paused: false });
    expect((await post(`${code}/pub/answer`, body, players[0].token)).status).toBe(200);
  });

  it('removes a player, closes their stream and refuses their token', async () => {
    await startServer();
    const { code, host, players } = await createGame(['Rude', 'Ana']);
    const rude = await new Watcher(code, players[0].token).open();
    const remove = (playerId: string) =>
      post(`${code}/pub/remove-player`, { playerId }, host.token);

    const removed = await remove(players[0].playerId);
    expect(removed.body.snapshot.players.map((p: Json) => p.nickname)).toEqual(['Host', 'Ana']);
    await vi.waitFor(() => expect(rude.ended).toBe(true));
    const reconnect = await fetch(`${servers[0].url}/api/rooms/${code}/pub/stream`, {
      headers: { 'X-Player-Token': players[0].token },
    });
    expect(reconnect.status).toBe(401);
    expect((await remove(players[0].playerId)).status).toBe(409);
    expect((await remove(host.playerId)).status).toBe(409);
  });

  it('waits at the reveal until the host moves on', async () => {
    await startServer();
    const { code, host } = await createGame(['Ana']);
    await post(`${code}/pub/start`, {}, host.token);
    await openQuestion(code, host);
    await post(`${code}/pub/skip`, { step: 'QUESTION', questionIndex: 0 }, host.token);
    const { rows } = await pool.query(
      `SELECT step, step_deadline_at FROM pub_games JOIN rooms ON id = room_id WHERE code = $1`,
      [code]
    );
    expect(rows).toEqual([{ step: 'REVEAL', step_deadline_at: null }]);
    expect((await post(`${code}/pub/pause`, { paused: true }, host.token)).status).toBe(409);
  });

  it('plays another game with the same people and new categories', async () => {
    await startServer();
    const { code, host, players } = await createGame(['Ana']);
    const [ana] = players;
    const setup = { categories: ['Sports'], questionCount: 10 };
    const newGame = (token: string) => post(`${code}/pub/new-game`, setup, token);
    const playOne = async (everyone: Player[]) => {
      expect((await post(`${code}/pub/start`, {}, host.token)).status).toBe(200);
      const { question } = await openQuestion(code, host);
      for (const { token } of everyone) {
        const body = { questionId: question.id, answer: 'close' };
        expect((await post(`${code}/pub/answer`, body, token)).status).toBe(200);
      }
      await phone.waitFor('REVEAL', 0);
      const accepted = await post(
        `${code}/pub/accept-answer`,
        { questionId: question.id, answer: 'close' },
        host.token
      );
      expect(accepted.status).toBe(200);
      return question.id as string;
    };
    const phone = await new Watcher(code, ana.token).open();
    await new Watcher(code, host.token).open();

    const first = await playOne([host, ana]);
    expect((await newGame(host.token)).status).toBe(409);
    await post(`${code}/pub/end`, {}, host.token);
    expect(await post(`${code}/pub/join`, { nickname: 'Late' })).toMatchObject({ status: 409 });
    expect((await newGame(ana.token)).status).toBe(403);
    // Ana saw the first question long ago too: having just been played, it moves last.
    await pool.query(`UPDATE room_players SET guest_seen_ids = $1 WHERE id = $2`, [
      ['older-1', first, 'older-2'],
      ana.playerId,
    ]);
    const reopened = await newGame(host.token);
    expect(reopened.body.snapshot).toMatchObject({ step: 'LOBBY', ...setup });

    const seen = await pool.query(`SELECT guest_seen_ids FROM room_players WHERE id = $1`, [
      ana.playerId,
    ]);
    expect(seen.rows[0].guest_seen_ids).toEqual(['older-1', 'older-2', first]);

    // The same phone is still in, and more people can join.
    await phone.waitFor('LOBBY');
    const late = await post(`${code}/pub/join`, { nickname: 'Late' });
    expect(late.status).toBe(200);

    // Accepting an answer to the first question works again in the second game.
    expect(await playOne([host, ana, late.body as Player])).not.toBe(first);
    const ended = await post(`${code}/pub/end`, {}, host.token);
    expect(ended.body.snapshot.standings).toMatchObject([
      { correctCount: 1 },
      { correctCount: 1 },
      { correctCount: 1 },
    ]);
  });

  it('gives the current state on request, with the same limits as the stream', async () => {
    await startServer();
    const { code, host, players } = await createGame(['Ana']);
    await post(`${code}/pub/start`, {}, host.token);
    await openQuestion(code, host);
    const get = async (token?: string) => {
      const response = await fetch(`${servers[0].url}/api/rooms/${code}/pub/state`, {
        headers: token ? { 'X-Player-Token': token } : {},
      });
      return { status: response.status, body: (await response.json()) as Json };
    };

    const ana = await get(players[0].token);
    expect(ana.status).toBe(200);
    expect(ana.body.snapshot).toMatchObject({
      step: 'QUESTION',
      viewer: { playerId: players[0].playerId },
      lockedIn: false,
    });
    expect(Math.abs(Date.now() - ana.body.snapshot.sentAt)).toBeLessThan(2_000);
    expect(JSON.stringify(ana.body)).not.toContain(ANSWER);
    expect((await get()).body.snapshot).toMatchObject({ step: 'QUESTION', viewer: null });
    expect((await get('wrong')).status).toBe(401);
  });

  it('ends a game from an open question without counting it', async () => {
    await startServer();
    const { code, host, players } = await createGame(['Ana']);
    await post(`${code}/pub/start`, {}, host.token);
    const { question } = await openQuestion(code, host);
    await post(`${code}/pub/answer`, { questionId: question.id, answer: ANSWER }, players[0].token);

    const ended = await post(`${code}/pub/end`, {}, host.token);
    expect(ended.body.snapshot).toMatchObject({
      step: 'FINAL_RESULTS',
      standings: [{ score: 0 }, { score: 0 }],
    });
    expect((await post(`${code}/pub/end`, {}, host.token)).status).toBe(409);
    expect(await post(`${code}/pub/join`, { nickname: 'Late' })).toMatchObject({ status: 409 });
  });

  it('takes 20 players, not counting a host who only runs the game', async () => {
    await startServer();
    const names = Array.from({ length: 20 }, (_, index) => `Player ${index + 1}`);
    const { code, host, players } = await createGame(names.slice(0, 1), { hostPlays: false });
    expect(await post(`${code}/pub/start`, {}, host.token)).toMatchObject({ status: 409 });
    // The rest join at the same moment.
    const joined = await Promise.all(
      names.slice(1).map((nickname) => post(`${code}/pub/join`, { nickname }))
    );
    expect(joined.map(({ status }) => status)).toEqual(Array(19).fill(200));
    expect(await post(`${code}/pub/join`, { nickname: 'Extra' })).toMatchObject({
      status: 409,
      body: { message: 'Room is full' },
    });

    const everyone = [...players, ...joined.map(({ body }) => body as Player)];
    const phones = await Promise.all(everyone.map(({ token }) => new Watcher(code, token).open()));
    const hostPhone = await new Watcher(code, host.token).open();
    await post(`${code}/pub/start`, {}, host.token);
    const { question, lockedIn } = await openQuestion(code, host);
    expect(lockedIn).toBeNull();
    const body = { questionId: question.id, answer: ANSWER };
    expect((await post(`${code}/pub/answer`, body, host.token)).status).toBe(403);

    // All 20 answer at once, and each twice.
    const replies = await Promise.all(
      [...everyone, ...everyone].map(({ token }) => post(`${code}/pub/answer`, body, token))
    );
    expect(replies.filter(({ status }) => status === 200)).toHaveLength(20);
    expect(replies.filter(({ status }) => status === 409)).toHaveLength(20);
    await hostPhone.waitFor('REVEAL', 0);
    expect(hostPhone.last.correctPlayerIds).toHaveLength(20);
    expect(hostPhone.last.myStanding).toBeNull();
    for (const phone of phones) {
      await phone.waitFor('REVEAL', 0);
      const versions = phone.snapshots.map(({ version }) => version);
      expect(versions).toEqual(versions.toSorted((a, b) => a - b));
    }
  });

  it('refuses a taken nickname and bad requests', async () => {
    await startServer();
    const { code, host } = await createGame(['Ana']);
    expect(await post(`${code}/pub/join`, { nickname: 'ANA' })).toMatchObject({
      status: 409,
      body: { message: 'Nickname is already taken' },
    });
    expect((await post(`${code}/pub/join`, { nickname: 'Bo', extra: 1 })).status).toBe(422);
    expect((await post(`${code}/pub/pause`, {}, host.token)).status).toBe(422);
    expect((await post(`${code}/pub/start`, {})).status).toBe(401);
    expect((await post(`${code}/pub/start`, {}, 'made-up')).status).toBe(401);
    expect((await post(`22222/pub/join`, { nickname: 'Bo' })).status).toBe(404);
    expect((await post('pub', { nickname: 'Host', categories: [] })).status).toBe(422);
  });

  it('keeps the two games apart', async () => {
    await startServer();
    const { code, host } = await createGame([]);
    const turns = await post('', { nickname: 'Host', categories: ['All'], numRounds: 5 });

    for (const [path, body] of [
      ['join', { nickname: 'Ana' }],
      ['start', {}],
      ['answer', { answer: 'x' }],
      ['advance', {}],
      ['disputes', { explanation: 'x' }],
      ['disputes/vote', { approve: true }],
      ['disputes/cancel', {}],
      ['continue', {}],
      ['skip', {}],
      ['award-dispute', {}],
      ['leave', {}],
      ['end', {}],
    ] as const) {
      const reply = await post(`${code}/${path}`, body, host.token);
      expect([path, reply.status, reply.body.mode]).toEqual([path, 409, 'pub']);
    }
    const poll = await fetch(`${servers[0].url}/api/rooms/${code}`);
    expect([poll.status, await poll.json()]).toEqual([
      409,
      { message: 'This is a pub mode room', mode: 'pub' },
    ]);

    for (const path of [
      'join',
      'start',
      'answer',
      'pause',
      'skip',
      'end',
      'accept-answer',
      'new-game',
      'remove-player',
    ]) {
      // The mode comes before the token and the body.
      const reply = await post(`${turns.body.code}/pub/${path}`, {});
      expect([path, reply.status, reply.body.mode]).toEqual([path, 409, 'turns']);
    }
    const stream = await fetch(`${servers[0].url}/api/rooms/${turns.body.code}/pub/stream`);
    expect([stream.status, (await stream.json()).mode]).toEqual([409, 'turns']);
  });

  it('finishes a question after a restart, waiting for phones to come back', async () => {
    await startServer();
    const { code, host, players } = await createGame(['Ana']);
    const before = await new Watcher(code, host.token).open();
    await new Watcher(code, players[0].token).open();
    await post(`${code}/pub/start`, {}, host.token);
    const { question } = await openQuestion(code, host);

    const stopping = performance.now();
    await servers[0].clock.stop();
    expect(performance.now() - stopping).toBeLessThan(500);
    await vi.waitFor(() => expect(before.ended).toBe(true));
    const url = await startServer();

    const hostPhone = await new Watcher(code, host.token, url).open();
    const body = { questionId: question.id, answer: ANSWER };
    await post(`${code}/pub/answer`, body, host.token, url);
    await vi.waitFor(() => expect(hostPhone.last.answeredCount).toBe(1));
    // Ana's phone hasn't reconnected yet, but may be about to.
    expect(hostPhone.last.step).toBe('QUESTION');

    // Nobody touches it again: only the saved deadline ends the question.
    await expireStep(code, 1_500);
    await servers[1].clock.update((await roomIdOf(code))!);
    await hostPhone.waitFor('REVEAL', 0);
  });

  it('picks up a running game that nobody is watching', async () => {
    await startServer();
    const { code, host } = await createGame(['Ana']);
    await post(`${code}/pub/start`, {}, host.token);
    await servers[0].clock.stop();
    await expireStep(code);
    const url = await startServer();
    const screen = await new Watcher(code, undefined, url).open();
    await screen.waitFor('QUESTION', 0);
  });

  it('moves on once when two copies of the app fire together', async () => {
    await startServer();
    await startServer();
    const { code, host } = await createGame(['Ana']);
    await post(`${code}/pub/start`, {}, host.token);
    const roomId = (await roomIdOf(code))!;
    const { rows: before } = await pool.query('SELECT version FROM rooms WHERE id = $1', [roomId]);
    await expireStep(code);
    await Promise.all(servers.map(({ clock }) => clock.update(roomId)));
    const { rows: after } = await pool.query(
      `SELECT version, step FROM rooms JOIN pub_games ON room_id = id WHERE id = $1`,
      [roomId]
    );
    expect(after).toEqual([{ version: before[0].version + 1, step: 'QUESTION' }]);
  });

  it('stops waiting for a phone that has been gone for 20 seconds', async () => {
    await startServer();
    const { code, host, players } = await createGame(['Ana']);
    const hostPhone = await new Watcher(code, host.token).open();
    await post(`${code}/pub/start`, {}, host.token);
    const { question } = await openQuestion(code, host);
    await post(`${code}/pub/answer`, { questionId: question.id, answer: 'x' }, host.token);
    await vi.waitFor(() => expect(hostPhone.last.answeredCount).toBe(1));
    expect(hostPhone.last.step).toBe('QUESTION');

    await pool.query(
      `UPDATE room_players SET last_seen_at = now() - interval '21 seconds' WHERE id = $1`,
      [players[0].playerId]
    );
    // The regular sweep notices.
    await hostPhone.waitFor('REVEAL', 0, 6_000);
    const ana = hostPhone.last.players.find((p: Json) => p.nickname === 'Ana');
    expect(ana.presence).toBe('stale');
  }, 10_000);

  async function roomIdOf(code: string): Promise<string | undefined> {
    const { rows } = await pool.query('SELECT id FROM rooms WHERE code = $1', [code]);
    return rows[0]?.id;
  }
});
