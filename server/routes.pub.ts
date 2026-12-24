import type { Express, Request, Response } from 'express';
import { and, asc, eq, lte, sql } from 'drizzle-orm';

import {
  acceptPubAnswerRequestSchema,
  createPubRoomRequestSchema,
  createPubRoomResponseSchema,
  endPubGameRequestSchema,
  joinPubRoomRequestSchema,
  joinPubRoomResponseSchema,
  newPubGameRequestSchema,
  PUB_MAX_PLAYERS,
  pausePubGameRequestSchema,
  pubActionResponseSchema,
  pubAnswers,
  pubGames,
  removePubPlayerRequestSchema,
  skipPubStepRequestSchema,
  startPubGameRequestSchema,
  submitPubAnswerRequestSchema,
  submitPubAnswerResponseSchema,
} from '@shared/models/pub';
import { disputes, roomPlayers, rooms, type Room, type RoomPlayer } from '@shared/schema';

import { db } from './db';
import type { PubClock } from './lib/pub-clock';
import {
  acceptWrongAnswer,
  advancePubGame,
  gradePubAnswer,
  isTimedStep,
  pausePubGame,
  pubAnswerMs,
  resumePubGame,
} from './lib/pub-engine';
import {
  buildPubSnapshot,
  loadPubState,
  mayAnswerPubQuestion,
  pubClockState,
  pubPlayersOf,
  pubQuestionsOpened,
  savePubClock,
  type PubState,
} from './lib/pub-state';
import { PUB_MAX_SCREENS } from './lib/pub-stream';
import {
  ACTIVE_TTL_MS,
  authenticateRoomPlayer,
  generatePlayerToken,
  generateRoomCode,
  getUserId,
  hasConstraint,
  isExpired,
  LOBBY_TTL_MS,
  MAX_ROOM_CODE_ATTEMPTS,
  parseRoomCode,
  requireHost,
  requireRoomMode,
  ROOM_CODE_CONSTRAINT,
  ROOM_NICKNAME_CONSTRAINT,
  RoomRouteError,
  selectRoomQuestionIds,
  sendRoomError,
  serializeRoomCategories,
  toAnswerQuestion,
  type RoomTransaction,
} from './routes.rooms';

// Pub mode's routes (STE-341). Addresses, errors and the stream format are agreed
// in a comment on STE-215: the pages rely on them.

const MIN_PLAYERS = 2;

function requirePubRoom(room: Room | undefined): Room {
  if (!room) throw new RoomRouteError(404, 'Room not found');
  if (isExpired(room)) throw new RoomRouteError(404, 'Room expired');
  requireRoomMode(room, 'pub');
  return room;
}

/** Locks the room, so that changes to one game happen one at a time. */
async function lockPubState(tx: RoomTransaction, req: Request): Promise<PubState> {
  const code = parseRoomCode(req.params.code);
  const [found] = await tx.select().from(rooms).where(eq(rooms.code, code)).limit(1).for('update');
  const room = requirePubRoom(found);
  const state = await loadPubState(tx, room.id);
  if (!state) throw new Error(`Pub room ${room.id} has no game`);
  return state;
}

async function bumpVersion(tx: RoomTransaction, roomId: string): Promise<void> {
  await tx
    .update(rooms)
    .set({ version: sql`${rooms.version} + 1` })
    .where(eq(rooms.id, roomId));
}

export function registerPubRoutes(app: Express, clock: PubClock): void {
  const snapshotFor = (state: PubState, viewerId: string | null) =>
    buildPubSnapshot(state, viewerId, clock.streams.hasPlayer, new Date());

  /** A host control: checks the room and the host, makes the change, replies. */
  function hostAction(
    action: string,
    change: (tx: RoomTransaction, state: PubState, req: Request, host: RoomPlayer) => Promise<void>
  ): void {
    app.post(`/api/rooms/:code/pub/${action}`, async (req: Request, res: Response) => {
      try {
        const { roomId, hostId } = await db.transaction(async (tx) => {
          const state = await lockPubState(tx, req);
          const host = await authenticateRoomPlayer(req, state.room.id, tx);
          requireHost(host, state.room);
          await change(tx, state, req, host);
          return { roomId: state.room.id, hostId: host.id };
        });

        const state = await clock.update(roomId);
        if (!state) throw new RoomRouteError(404, 'Room expired');
        return res.json(pubActionResponseSchema.parse({ snapshot: snapshotFor(state, hostId) }));
      } catch (error) {
        return sendRoomError(res, error, `Error in pub room action ${action}:`);
      }
    });
  }

  app.post('/api/rooms/pub', async (req, res) => {
    try {
      const input = createPubRoomRequestSchema.parse(req.body);
      const now = new Date();
      await db.delete(rooms).where(lte(rooms.expiresAt, now));

      for (let attempt = 0; attempt < MAX_ROOM_CODE_ATTEMPTS; attempt++) {
        try {
          const created = await db.transaction(async (tx) => {
            const [room] = await tx
              .insert(rooms)
              .values({
                code: generateRoomCode(),
                mode: 'pub',
                category: serializeRoomCategories(input.categories),
                // Required, but pub mode reads pub_games.question_count instead.
                numRounds: input.questionCount,
                expiresAt: new Date(now.getTime() + LOBBY_TTL_MS),
              })
              .returning();
            await tx.insert(pubGames).values({
              roomId: room.id,
              questionCount: input.questionCount,
              hostPlays: input.hostPlays,
            });
            const [host] = await tx
              .insert(roomPlayers)
              .values({
                roomId: room.id,
                nickname: input.nickname,
                token: generatePlayerToken(),
                joinOrder: 0,
                isHost: true,
                userId: getUserId(req) ?? null,
              })
              .returning();
            await tx.update(rooms).set({ hostPlayerId: host.id }).where(eq(rooms.id, room.id));
            return { code: room.code, playerId: host.id, token: host.token };
          });
          return res.status(201).json(createPubRoomResponseSchema.parse(created));
        } catch (error) {
          if (!hasConstraint(error, ROOM_CODE_CONSTRAINT)) throw error;
        }
      }
      throw new Error('Unable to generate a unique room code');
    } catch (error) {
      return sendRoomError(res, error, 'Error creating pub room:');
    }
  });

  app.post('/api/rooms/:code/pub/join', async (req, res) => {
    try {
      const player = await db.transaction(async (tx) => {
        const state = await lockPubState(tx, req);
        const input = joinPubRoomRequestSchema.parse(req.body);
        const { room, game, members } = state;
        if (game.step === 'FINAL_RESULTS') throw new RoomRouteError(409, 'Game has ended');
        if (pubPlayersOf(game, members).length >= PUB_MAX_PLAYERS) {
          throw new RoomRouteError(409, 'Room is full');
        }

        const everyone = await tx
          .select({ joinOrder: roomPlayers.joinOrder })
          .from(roomPlayers)
          .where(eq(roomPlayers.roomId, room.id))
          .orderBy(asc(roomPlayers.joinOrder));
        const userId = getUserId(req) ?? null;
        const [joined] = await tx
          .insert(roomPlayers)
          .values({
            roomId: room.id,
            nickname: input.nickname,
            token: generatePlayerToken(),
            joinOrder: (everyone.at(-1)?.joinOrder ?? -1) + 1,
            questionCount: pubQuestionsOpened(pubClockState(state)),
            userId,
            // Signed-in players' history is already on the server.
            guestSeenIds: userId === null ? (input.excludeQuestionIds ?? []) : null,
          })
          .returning();
        await bumpVersion(tx, room.id);
        return joined;
      });

      const state = await clock.update(player.roomId);
      if (!state) throw new RoomRouteError(404, 'Room expired');
      return res.json(
        joinPubRoomResponseSchema.parse({
          playerId: player.id,
          token: player.token,
          snapshot: snapshotFor(state, player.id),
        })
      );
    } catch (error) {
      const known = hasConstraint(error, ROOM_NICKNAME_CONSTRAINT)
        ? new RoomRouteError(409, 'Nickname is already taken')
        : error;
      return sendRoomError(res, known, 'Error joining pub room:');
    }
  });

  app.get('/api/rooms/:code/pub/stream', async (req, res) => {
    try {
      const code = parseRoomCode(req.params.code);
      const [found] = await db.select().from(rooms).where(eq(rooms.code, code)).limit(1);
      const room = requirePubRoom(found);
      // With no header this is a shared screen. A wrong token is refused rather
      // than treated as one, so that a removed player's phone finds out.
      const player =
        req.get('X-Player-Token') === undefined ? null : await authenticateRoomPlayer(req, room.id);
      if (!player && clock.streams.screenCount(room.id) >= PUB_MAX_SCREENS) {
        throw new RoomRouteError(409, 'Too many shared screens are open for this room');
      }
      if (player) await clock.markSeen([player.id]);
      // The client can leave, or the server start closing, while the lines above wait.
      if (res.destroyed) return;
      if (clock.streams.isClosing) throw new RoomRouteError(503, 'Server is restarting');

      clock.streams.open(res, room.id, player?.id ?? null, () => {
        if (!player || clock.streams.isClosing) return;
        void clock.markSeen([player.id]).then(() => clock.updateInBackground(room.id));
      });
      await clock.updateInBackground(room.id);
    } catch (error) {
      sendRoomError(res, error, 'Error opening pub stream:');
    }
  });

  // What the stream would send now, as an ordinary response. Pages ask for it when
  // the stream seems to be running late.
  app.get('/api/rooms/:code/pub/state', async (req, res) => {
    try {
      const code = parseRoomCode(req.params.code);
      const [found] = await db.select().from(rooms).where(eq(rooms.code, code)).limit(1);
      const room = requirePubRoom(found);
      const player =
        req.get('X-Player-Token') === undefined ? null : await authenticateRoomPlayer(req, room.id);
      const state = await clock.update(room.id);
      if (!state) throw new RoomRouteError(404, 'Room expired');
      res.set('Cache-Control', 'no-store');
      return res.json(
        pubActionResponseSchema.parse({ snapshot: snapshotFor(state, player?.id ?? null) })
      );
    } catch (error) {
      return sendRoomError(res, error, 'Error reading pub state:');
    }
  });

  app.post('/api/rooms/:code/pub/answer', async (req, res) => {
    // Taken before waiting for the lock, so a busy room doesn't cost anyone points.
    const arrivedAt = new Date();
    try {
      const roomId = await db.transaction(async (tx) => {
        const state = await lockPubState(tx, req);
        const { room, game, members, question, answers } = state;
        const player = await authenticateRoomPlayer(req, room.id, tx);
        const input = submitPubAnswerRequestSchema.parse(req.body);

        if (!pubPlayersOf(game, members).some(({ id }) => id === player.id)) {
          throw new RoomRouteError(403, 'The host is only running this game');
        }
        const answerMs = pubAnswerMs(pubClockState(state), arrivedAt);
        if (answerMs === null || !question || question.id !== input.questionId) {
          throw new RoomRouteError(409, 'This question is not accepting answers');
        }
        if (!mayAnswerPubQuestion(player, room.currentQuestionIndex)) {
          throw new RoomRouteError(409, 'You can answer from the next question');
        }
        if (answers.some((a) => a.playerId === player.id && a.questionId === question.id)) {
          throw new RoomRouteError(409, 'You have already answered this question');
        }

        await tx.insert(pubAnswers).values({
          roomId: room.id,
          questionId: question.id,
          playerId: player.id,
          answerText: input.answer,
          arrivedAt,
          answerMs,
          ...gradePubAnswer(input.answer, toAnswerQuestion(question), answerMs),
        });
        await bumpVersion(tx, room.id);
        return room.id;
      });

      void clock.updateInBackground(roomId);
      return res.json(submitPubAnswerResponseSchema.parse({ lockedIn: true }));
    } catch (error) {
      return sendRoomError(res, error, 'Error answering pub question:');
    }
  });

  hostAction('start', async (tx, state, req, host) => {
    const { excludeQuestionIds = [] } = startPubGameRequestSchema.parse(req.body);
    const { room, game, members } = state;
    if (game.step !== 'LOBBY') throw new RoomRouteError(409, 'Game has already started');
    const players = pubPlayersOf(game, members);
    if (players.length < MIN_PLAYERS) {
      throw new RoomRouteError(409, 'At least two players are required to start');
    }

    const questionIds = await selectRoomQuestionIds(tx, {
      category: room.category,
      // Everyone, because a host who only runs the game sees the questions too.
      players: members,
      host,
      hostExcludeQuestionIds: excludeQuestionIds,
      count: game.questionCount,
    });
    const now = new Date();
    await tx
      .update(rooms)
      .set({
        status: 'active',
        questionIds,
        expiresAt: new Date(now.getTime() + ACTIVE_TTL_MS),
      })
      .where(eq(rooms.id, room.id));
    await savePubClock(tx, room.id, advancePubGame(pubClockState(state), game.questionCount, now));
  });

  hostAction('pause', async (tx, state, req) => {
    const { paused } = pausePubGameRequestSchema.parse(req.body);
    const current = pubClockState(state);
    if (!isTimedStep(current.step)) {
      throw new RoomRouteError(409, 'Nothing is counting down');
    }
    const next = (paused ? pausePubGame : resumePubGame)(current, new Date());
    if (next !== current) await savePubClock(tx, state.room.id, next);
  });

  hostAction('skip', async (tx, state, req) => {
    const input = skipPubStepRequestSchema.parse(req.body);
    const current = pubClockState(state);
    if (current.step !== input.step || current.questionIndex !== input.questionIndex) {
      throw new RoomRouteError(409, 'Game has already moved on');
    }
    await savePubClock(
      tx,
      state.room.id,
      advancePubGame(current, state.game.questionCount, new Date())
    );
  });

  hostAction('end', async (tx, state, req) => {
    endPubGameRequestSchema.parse(req.body);
    const { room, game } = state;
    if (game.step === 'FINAL_RESULTS') throw new RoomRouteError(409, 'Game has already ended');
    if (game.step === 'QUESTION') {
      // Nobody has seen this question's answer, and some hadn't had their turn at
      // it, so it doesn't count towards the results.
      await tx
        .delete(pubAnswers)
        .where(
          and(
            eq(pubAnswers.roomId, room.id),
            eq(pubAnswers.questionId, room.questionIds[room.currentQuestionIndex])
          )
        );
    }
    await savePubClock(tx, room.id, {
      step: 'FINAL_RESULTS',
      questionIndex: room.currentQuestionIndex,
      stepDeadlineAt: null,
      pausedRemainingMs: null,
    });
  });

  hostAction('new-game', async (tx, state, req) => {
    const { categories, questionCount } = newPubGameRequestSchema.parse(req.body);
    const { room, game } = state;
    if (game.step !== 'FINAL_RESULTS') throw new RoomRouteError(409, 'Game has not ended');

    await tx.delete(pubAnswers).where(eq(pubAnswers.roomId, room.id));
    // Everyone plays from the first question again. Guests' seen questions were
    // noted when they joined, so move the ones just played to the end: questions
    // seen longest ago come back first.
    const played = room.questionIds.slice(0, room.currentQuestionIndex + 1);
    const playedArray = sql`ARRAY[${sql.join(
      played.map((id) => sql`${id}`),
      sql`, `
    )}]::text[]`;
    await tx
      .update(roomPlayers)
      .set({
        questionCount: 0,
        ...(played.length > 0
          ? {
              guestSeenIds: sql`CASE WHEN ${roomPlayers.userId} IS NULL
                THEN ARRAY(
                  SELECT seen.id
                  FROM unnest(${roomPlayers.guestSeenIds}) WITH ORDINALITY AS seen(id, position)
                  WHERE seen.id <> ALL(${playedArray})
                  ORDER BY seen.position
                ) || ${playedArray} END`,
            }
          : {}),
      })
      .where(eq(roomPlayers.roomId, room.id));
    await tx.update(pubGames).set({ questionCount }).where(eq(pubGames.roomId, room.id));
    await tx
      .update(rooms)
      .set({
        status: 'lobby',
        category: serializeRoomCategories(categories),
        numRounds: questionCount,
        questionIds: [],
        expiresAt: new Date(Date.now() + LOBBY_TTL_MS),
      })
      .where(eq(rooms.id, room.id));
    await savePubClock(tx, room.id, {
      step: 'LOBBY',
      questionIndex: 0,
      stepDeadlineAt: null,
      pausedRemainingMs: null,
    });
  });

  hostAction('accept-answer', async (tx, state, req) => {
    const input = acceptPubAnswerRequestSchema.parse(req.body);
    const { room, game, members, question, answers } = state;
    if (game.step !== 'REVEAL' || !question || question.id !== input.questionId) {
      throw new RoomRouteError(409, 'Answers can only be accepted while they are revealed');
    }

    const players = new Map(pubPlayersOf(game, members).map((player) => [player.id, player]));
    const accepted = acceptWrongAnswer(
      answers.filter((a) => a.questionId === question.id && players.has(a.playerId)),
      input.answer,
      toAnswerQuestion(question).difficulty
    );
    // A second tap finds nothing left to accept.
    if (accepted.length === 0) return;

    for (const { id, verdict, points } of accepted) {
      await tx.update(pubAnswers).set({ verdict, points }).where(eq(pubAnswers.id, id));
    }
    const [first] = accepted;
    const names = accepted.map(({ playerId }) => players.get(playerId)!.nickname);
    await tx.insert(disputes).values({
      questionId: question.id,
      questionText: question.question,
      correctAnswer: question.answer,
      teamName: names[0],
      submittedAnswer: first.answerText,
      teamExplanation: `Pub mode: the host accepted this answer. Typed by: ${names.join(', ')}.`,
      roomId: room.id,
      roomCode: room.code,
      // Unique even when the room plays several games: the answer's id is its own.
      attemptKey: `${room.id}:${first.id}`,
      disputingPlayerId: first.playerId,
      disputingPlayerName: names[0],
      outcome: 'approved',
      originalPointsDelta: 0,
      finalPointsDelta: first.points,
      decidedAt: new Date(),
    });
    await bumpVersion(tx, room.id);
  });

  hostAction('remove-player', async (tx, state, req, host) => {
    const { playerId } = removePubPlayerRequestSchema.parse(req.body);
    if (playerId === host.id) throw new RoomRouteError(409, 'The host cannot be removed');
    if (!state.members.some((member) => member.id === playerId)) {
      throw new RoomRouteError(409, 'Player is not in this room');
    }
    await tx.update(roomPlayers).set({ leftAt: new Date() }).where(eq(roomPlayers.id, playerId));
    await bumpVersion(tx, state.room.id);
  });
}
