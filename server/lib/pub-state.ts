import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import {
  PUB_LEADERBOARD_TOP_SIZE,
  PUB_REVEAL_TOP_SIZE,
  pubAnswers,
  pubGames,
  pubSnapshotSchema,
  type PubAnswer,
  type PubGame,
  type PubSnapshot,
} from '@shared/models/pub';
import {
  questions,
  roomPlayers,
  rooms,
  type Question,
  type Room,
  type RoomPlayer,
  type RoomPresence,
} from '@shared/schema';

import type { db } from '../db';
import {
  advancePubGame,
  groupWrongAnswers,
  haveAllAnswered,
  isPubStepOver,
  PUB_MAX_POINTS,
  pubTimer,
  rankPubPlayers,
  type PubClockState,
} from './pub-engine';

// What a pub game looks like in the database, and what each viewer may see of it
// (STE-341).

type PubReadDatabase = Pick<typeof db, 'select'>;
type PubWriteDatabase = Pick<typeof db, 'update'>;

/** How long after losing its live stream a phone still counts as connected. */
export const PUB_RECONNECT_GRACE_MS = 20_000;

export interface PubState {
  room: Room;
  game: PubGame;
  // Everyone still in the room, including a host who only runs the game.
  members: RoomPlayer[];
  // The question being played or just played. Null in the lobby and final results.
  question: Question | null;
  answers: PubAnswer[];
}

export type HasOpenStream = (playerId: string) => boolean;

/**
 * Reads a whole game. Pass a transaction that holds the room's lock or reads one
 * fixed moment: otherwise a step from one moment could be paired with a question
 * from the next, and reveal its answer.
 */
export async function loadPubState(
  database: PubReadDatabase,
  roomId: string
): Promise<PubState | null> {
  const [row] = await database
    .select({ room: rooms, game: pubGames })
    .from(rooms)
    .innerJoin(pubGames, eq(pubGames.roomId, rooms.id))
    .where(eq(rooms.id, roomId))
    .limit(1);
  if (!row) return null;

  const { room, game } = row;
  const members = await database
    .select()
    .from(roomPlayers)
    .where(and(eq(roomPlayers.roomId, roomId), isNull(roomPlayers.leftAt)))
    .orderBy(asc(roomPlayers.joinOrder));
  const answers = await database.select().from(pubAnswers).where(eq(pubAnswers.roomId, roomId));

  let question: Question | null = null;
  if (game.step !== 'LOBBY' && game.step !== 'FINAL_RESULTS') {
    [question = null] = await database
      .select()
      .from(questions)
      .where(eq(questions.id, room.questionIds[room.currentQuestionIndex]))
      .limit(1);
  }

  return { room, game, members, question, answers };
}

export function pubClockState({ room, game }: Pick<PubState, 'room' | 'game'>): PubClockState {
  return {
    step: game.step,
    questionIndex: room.currentQuestionIndex,
    stepDeadlineAt: game.stepDeadlineAt,
    pausedRemainingMs: game.pausedRemainingMs,
  };
}

/** Everyone taking part: not a host who only runs the game. */
export function pubPlayersOf(game: PubGame, members: readonly RoomPlayer[]): RoomPlayer[] {
  return members.filter((member) => game.hostPlays || !member.isHost);
}

/**
 * Whether a player may answer the current question. Someone who joins while a
 * question is open starts with the next one. In a pub room,
 * `room_players.question_count` holds how many questions had already opened when
 * the player joined; joining sets it, and nothing changes it afterwards.
 */
export function mayAnswerPubQuestion(player: RoomPlayer, questionIndex: number): boolean {
  return questionIndex >= player.questionCount;
}

/** The value of `room_players.question_count` for someone joining now. */
export function pubQuestionsOpened({ step, questionIndex }: PubClockState): number {
  if (step === 'LOBBY') return 0;
  return step === 'GET_READY' ? questionIndex : questionIndex + 1;
}

function currentAnswers({ room, answers }: PubState): PubAnswer[] {
  const questionId = room.questionIds[room.currentQuestionIndex];
  return answers.filter((answer) => answer.questionId === questionId);
}

function pubPresence(player: RoomPlayer, hasOpenStream: HasOpenStream, now: Date): RoomPresence {
  if (hasOpenStream(player.id)) return 'online';
  return now.getTime() - player.lastSeenAt.getTime() < PUB_RECONNECT_GRACE_MS ? 'away' : 'stale';
}

/** The step to move to now, or null to stay: time ran out, or everyone answered. */
export function duePubStep(
  state: PubState,
  hasOpenStream: HasOpenStream,
  now: Date
): PubClockState | null {
  const clock = pubClockState(state);
  const advance = () => advancePubGame(clock, state.game.questionCount, now);
  if (isPubStepOver(clock, now)) return advance();
  // A paused question has no deadline. This check runs again on resume.
  if (clock.step !== 'QUESTION' || !clock.stepDeadlineAt) return null;

  // A phone that has just dropped is waited for. That covers a server restart,
  // when every phone reconnects at a slightly different moment.
  const expected = pubPlayersOf(state.game, state.members).filter(
    (player) =>
      mayAnswerPubQuestion(player, clock.questionIndex) &&
      pubPresence(player, hasOpenStream, now) !== 'stale'
  );
  const allAnswered = haveAllAnswered(
    expected.map((player) => player.id),
    currentAnswers(state).map((answer) => answer.playerId)
  );
  return allAnswered ? advance() : null;
}

/** Saves a step or a pause. Call it while holding the room's lock. */
export async function savePubClock(
  tx: PubWriteDatabase,
  roomId: string,
  { step, questionIndex, stepDeadlineAt, pausedRemainingMs }: PubClockState
): Promise<void> {
  await tx
    .update(pubGames)
    .set({ step, stepDeadlineAt, pausedRemainingMs })
    .where(eq(pubGames.roomId, roomId));
  await tx
    .update(rooms)
    .set({
      currentQuestionIndex: questionIndex,
      version: sql`${rooms.version} + 1`,
      ...(step === 'FINAL_RESULTS' ? { status: 'finished' as const } : {}),
    })
    .where(eq(rooms.id, roomId));
}

/** Changes whenever viewers should be sent the state again. */
export function pubStateSignature(state: PubState, hasOpenStream: HasOpenStream, now: Date) {
  const presences = state.members.map((member) => pubPresence(member, hasOpenStream, now));
  return [state.room.version, ...presences].join(' ');
}

/**
 * What one viewer may see. `viewerId` is null for the shared screen. The strict
 * schema throws on an answer, verdict or score that doesn't belong to the step.
 */
export function buildPubSnapshot(
  state: PubState,
  viewerId: string | null,
  hasOpenStream: HasOpenStream,
  now: Date
): PubSnapshot {
  const { room, game, members, question } = state;
  const players = pubPlayersOf(game, members);
  const viewer = members.find((member) => member.id === viewerId);
  const viewerPlays = players.some((player) => player.id === viewerId);
  const base = {
    mode: 'pub',
    code: room.code,
    version: room.version,
    sentAt: now.getTime(),
    categories: room.category.split(','),
    questionCount: game.questionCount,
    players: players.map((player) => ({
      id: player.id,
      nickname: player.nickname,
      isHost: player.isHost,
      presence: pubPresence(player, hasOpenStream, now),
    })),
    viewer: viewer ? { playerId: viewer.id, isHost: viewer.isHost, isPlaying: viewerPlays } : null,
  };

  if (game.step === 'LOBBY') return pubSnapshotSchema.parse({ ...base, step: 'LOBBY' });

  const standings = () => rankPubPlayers(players, state.answers);
  const standingOf = (ranking: ReturnType<typeof standings>) =>
    ranking.find((standing) => standing.playerId === viewerId) ?? null;

  if (game.step === 'FINAL_RESULTS') {
    const ranking = standings();
    return pubSnapshotSchema.parse({
      ...base,
      step: 'FINAL_RESULTS',
      standings: ranking,
      myStanding: standingOf(ranking),
    });
  }

  const questionIndex = room.currentQuestionIndex;
  const timed = { ...base, questionIndex, timer: pubTimer(pubClockState(state), now) };

  if (game.step === 'LEADERBOARD') {
    const ranking = standings();
    return pubSnapshotSchema.parse({
      ...timed,
      step: 'LEADERBOARD',
      top: ranking.slice(0, PUB_LEADERBOARD_TOP_SIZE),
      myStanding: standingOf(ranking),
    });
  }

  if (!question) throw new Error(`Question ${questionIndex} of room ${room.id} not found`);
  const openQuestion = {
    id: question.id,
    question: question.question,
    category: question.category,
    difficulty: question.difficulty,
    maxPoints: PUB_MAX_POINTS[question.difficulty as keyof typeof PUB_MAX_POINTS],
  };
  if (game.step === 'GET_READY') {
    return pubSnapshotSchema.parse({ ...timed, step: 'GET_READY', question: openQuestion });
  }

  const playerIds = new Set(players.map((player) => player.id));
  const answers = currentAnswers(state).filter((answer) => playerIds.has(answer.playerId));
  const myAnswer = answers.find((answer) => answer.playerId === viewerId);
  if (game.step === 'QUESTION') {
    const mayAnswer = viewer && viewerPlays && mayAnswerPubQuestion(viewer, questionIndex);
    return pubSnapshotSchema.parse({
      ...timed,
      step: 'QUESTION',
      question: openQuestion,
      answeredCount: answers.length,
      lockedIn: mayAnswer ? myAnswer !== undefined : null,
    });
  }

  const ranking = standings();
  return pubSnapshotSchema.parse({
    ...base,
    questionIndex,
    step: 'REVEAL',
    question: { ...openQuestion, answer: question.answer, explanation: question.explanation },
    correctPlayerIds: answers
      .filter((answer) => answer.verdict === 'CORRECT')
      .sort((a, b) => a.answerMs - b.answerMs)
      .map((answer) => answer.playerId),
    top: ranking.slice(0, PUB_REVEAL_TOP_SIZE),
    myResult: myAnswer
      ? {
          submittedAnswer: myAnswer.answerText,
          verdict: myAnswer.verdict,
          points: myAnswer.points,
          answerMs: myAnswer.answerMs,
        }
      : null,
    myStanding: standingOf(ranking),
    wrongAnswerGroups: viewer?.isHost ? groupWrongAnswers(answers) : null,
  });
}
