import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { VALID_CATEGORIES } from '../constants/categories';
import {
  createRoomResponseSchema,
  excludeQuestionIdsSchema,
  roomCategoriesSchema,
  roomCodeSchema,
  roomNicknameSchema,
  roomPlayers,
  roomPresenceSchema,
  rooms,
} from './rooms';

// Pub mode (STE-215): everyone answers the same question at once, against a
// server-run clock. Pub rooms reuse `rooms` (code, status, version, categories,
// question_ids, current_question_index) and `room_players`. For a pub room,
// `pub_games.step` replaces `rooms.phase`, and `pub_games.question_count`
// replaces `rooms.num_rounds`. `room_players.question_count` holds how many
// questions had opened before the player joined, so late joiners start with the
// next one.

export const PUB_STEPS = [
  'LOBBY',
  'GET_READY',
  'QUESTION',
  'REVEAL',
  'LEADERBOARD',
  'FINAL_RESULTS',
] as const;
export const PUB_VERDICTS = ['CORRECT', 'INCORRECT'] as const;
export const PUB_QUESTION_COUNT_OPTIONS = [10, 20, 30] as const;
export const DEFAULT_PUB_QUESTION_COUNT = 20;
// A host who only runs the game does not use one of these places.
export const PUB_MAX_PLAYERS = 20;
export const PUB_MAX_ANSWER_LENGTH = 200;
export const PUB_REVEAL_TOP_SIZE = 5;
export const PUB_LEADERBOARD_TOP_SIZE = 10;

export const pubStepEnum = pgEnum('pub_step', PUB_STEPS);
export const pubVerdictEnum = pgEnum('pub_verdict', PUB_VERDICTS);

export const pubGames = pgTable(
  'pub_games',
  {
    roomId: uuid('room_id')
      .primaryKey()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    step: pubStepEnum('step').notNull().default('LOBBY'),
    // When the running step ends. NULL while paused and in untimed steps, so a
    // clock looking for passed deadlines never picks those up.
    stepDeadlineAt: timestamp('step_deadline_at', { withTimezone: true }),
    // Time left on the step when the host paused. NULL unless paused.
    pausedRemainingMs: integer('paused_remaining_ms'),
    questionCount: integer('question_count').notNull().default(DEFAULT_PUB_QUESTION_COUNT),
    hostPlays: boolean('host_plays').notNull().default(true),
  },
  (table) => [
    check('pub_games_question_count_positive', sql`${table.questionCount} > 0`),
    check('pub_games_paused_remaining_nonnegative', sql`${table.pausedRemainingMs} >= 0`),
    // A timed step is either running or paused; an untimed step is neither. The
    // reveal is untimed, but a copy of the app from before STE-346 sets a deadline.
    check(
      'pub_games_step_timing',
      sql`CASE WHEN ${table.step} IN ('LOBBY', 'FINAL_RESULTS') THEN num_nonnulls(${table.stepDeadlineAt}, ${table.pausedRemainingMs}) = 0 WHEN ${table.step} = 'REVEAL' THEN num_nonnulls(${table.stepDeadlineAt}, ${table.pausedRemainingMs}) <= 1 ELSE num_nonnulls(${table.stepDeadlineAt}, ${table.pausedRemainingMs}) = 1 END`
    ),
  ]
);

// No row means the player did not answer, which scores 0.
export const pubAnswers = pgTable(
  'pub_answers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    roomId: uuid('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    questionId: varchar('question_id').notNull(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => roomPlayers.id, { onDelete: 'cascade' }),
    answerText: text('answer_text').notNull(),
    arrivedAt: timestamp('arrived_at', { withTimezone: true }).notNull().defaultNow(),
    // Time from the question opening to arrival, excluding pauses. It can't be
    // worked out later, because the question's deadline is overwritten at the
    // next step. Tie-breaks and accepted disputes both need it.
    answerMs: integer('answer_ms').notNull(),
    verdict: pubVerdictEnum('verdict').notNull(),
    points: integer('points').notNull().default(0),
  },
  (table) => [
    // Blocks a second answer.
    uniqueIndex('uq_pub_answers_room_question_player').on(
      table.roomId,
      table.questionId,
      table.playerId
    ),
    check('pub_answers_answer_ms_nonnegative', sql`${table.answerMs} >= 0`),
    check('pub_answers_points_nonnegative', sql`${table.points} >= 0`),
  ]
);

export type PubGame = typeof pubGames.$inferSelect;
export type InsertPubGame = typeof pubGames.$inferInsert;
export type PubAnswer = typeof pubAnswers.$inferSelect;
export type InsertPubAnswer = typeof pubAnswers.$inferInsert;

export const pubStepSchema = z.enum(PUB_STEPS);
export const pubVerdictSchema = z.enum(PUB_VERDICTS);
export const pubQuestionCountSchema = z.literal(PUB_QUESTION_COUNT_OPTIONS);
export const pubAnswerTextSchema = z.string().trim().min(1).max(PUB_MAX_ANSWER_LENGTH);

export type PubStep = z.infer<typeof pubStepSchema>;
export type PubVerdict = z.infer<typeof pubVerdictSchema>;
export type PubQuestionCount = z.infer<typeof pubQuestionCountSchema>;

// --- Snapshot: the full state sent to one phone or shared screen ---
//
// Every object is strict, so parsing before sending fails on an answer, verdict
// or score that does not belong to the step instead of passing it on.

// No score here: a score that changes mid-question would give away who is right.
export const pubPlayerSchema = z.strictObject({
  id: z.uuid(),
  nickname: roomNicknameSchema,
  isHost: z.boolean(),
  presence: roomPresenceSchema,
});

// Who this snapshot is for. The shared screen has no player, so it gets null.
export const pubViewerSchema = z.strictObject({
  playerId: z.uuid(),
  isHost: z.boolean(),
  // False for a host who only runs the game.
  isPlaying: z.boolean(),
});

// Time left when the snapshot was made (`sentAt`).
export const pubTimerSchema = z.strictObject({
  remainingMs: z.number().int().nonnegative(),
  durationMs: z.number().int().positive(),
  paused: z.boolean(),
});

// Leaves out tags and sources, which can hint at the answer.
export const pubOpenQuestionSchema = z.strictObject({
  id: z.string().min(1),
  question: z.string().min(1),
  category: z.enum(VALID_CATEGORIES),
  difficulty: z.enum(['Easy', 'Medium', 'Hard']),
  maxPoints: z.number().int().positive(),
});

export const pubRevealedQuestionSchema = pubOpenQuestionSchema.extend({
  answer: z.string().min(1),
  explanation: z.string().min(1),
});

export const pubStandingSchema = z.strictObject({
  rank: z.number().int().positive(),
  playerId: z.uuid(),
  nickname: roomNicknameSchema,
  score: z.number().int().nonnegative(),
  correctCount: z.number().int().nonnegative(),
});

export const pubAnswerResultSchema = z.strictObject({
  submittedAnswer: z.string().min(1),
  verdict: pubVerdictSchema,
  points: z.number().int().nonnegative(),
  answerMs: z.number().int().nonnegative(),
});

// Matching wrong answers, grouped so the host can accept one for everyone who typed it.
export const pubWrongAnswerGroupSchema = z.strictObject({
  answer: z.string().min(1),
  playerIds: z.array(z.uuid()).min(1),
});

const pubSnapshotBaseSchema = z.strictObject({
  mode: z.literal('pub'),
  code: roomCodeSchema,
  version: z.number().int().positive(),
  // The server's clock, in milliseconds, when this was made. Phones compare it
  // between snapshots to notice one that arrived late. They never assume that their
  // own clock is right.
  sentAt: z.number().int().positive(),
  categories: roomCategoriesSchema,
  questionCount: pubQuestionCountSchema,
  // Everyone taking part. A host who only runs the game is not listed.
  players: z.array(pubPlayerSchema).max(PUB_MAX_PLAYERS),
  viewer: pubViewerSchema.nullable(),
});

const pubInGameSnapshotSchema = pubSnapshotBaseSchema.extend({
  questionIndex: z.number().int().nonnegative(),
});
const pubTimedSnapshotSchema = pubInGameSnapshotSchema.extend({ timer: pubTimerSchema });

export const pubSnapshotSchema = z
  .discriminatedUnion('step', [
    pubSnapshotBaseSchema.extend({ step: z.literal('LOBBY') }),
    // Time to read the question. Nobody can answer yet.
    pubTimedSnapshotSchema.extend({
      step: z.literal('GET_READY'),
      question: pubOpenQuestionSchema,
    }),
    pubTimedSnapshotSchema.extend({
      step: z.literal('QUESTION'),
      question: pubOpenQuestionSchema,
      answeredCount: z.number().int().nonnegative(),
      // Whether the viewer has answered. Null for a viewer who isn't playing.
      lockedIn: z.boolean().nullable(),
    }),
    // No timer: it stays up until the host moves on.
    pubInGameSnapshotSchema.extend({
      step: z.literal('REVEAL'),
      question: pubRevealedQuestionSchema,
      // Fastest first.
      correctPlayerIds: z.array(z.uuid()),
      top: z.array(pubStandingSchema).max(PUB_REVEAL_TOP_SIZE),
      // Null if the viewer didn't answer or isn't playing.
      myResult: pubAnswerResultSchema.nullable(),
      myStanding: pubStandingSchema.nullable(),
      // Null for everyone except the host.
      wrongAnswerGroups: z.array(pubWrongAnswerGroupSchema).nullable(),
    }),
    pubTimedSnapshotSchema.extend({
      step: z.literal('LEADERBOARD'),
      top: z.array(pubStandingSchema).max(PUB_LEADERBOARD_TOP_SIZE),
      myStanding: pubStandingSchema.nullable(),
    }),
    pubSnapshotBaseSchema.extend({
      step: z.literal('FINAL_RESULTS'),
      // Not capped: players who left may still be ranked.
      standings: z.array(pubStandingSchema),
      myStanding: pubStandingSchema.nullable(),
    }),
  ])
  .superRefine((snapshot, context) => {
    if ('questionIndex' in snapshot && snapshot.questionIndex >= snapshot.questionCount) {
      context.addIssue({
        code: 'custom',
        path: ['questionIndex'],
        message: 'questionIndex must be below questionCount',
      });
    }

    if (
      snapshot.step === 'REVEAL' &&
      snapshot.wrongAnswerGroups !== null &&
      !snapshot.viewer?.isHost
    ) {
      context.addIssue({
        code: 'custom',
        path: ['wrongAnswerGroups'],
        message: 'only the host may receive wrong answer groups',
      });
    }
  });

export type PubPlayer = z.infer<typeof pubPlayerSchema>;
export type PubViewer = z.infer<typeof pubViewerSchema>;
export type PubTimer = z.infer<typeof pubTimerSchema>;
export type PubOpenQuestion = z.infer<typeof pubOpenQuestionSchema>;
export type PubRevealedQuestion = z.infer<typeof pubRevealedQuestionSchema>;
export type PubStanding = z.infer<typeof pubStandingSchema>;
export type PubAnswerResult = z.infer<typeof pubAnswerResultSchema>;
export type PubWrongAnswerGroup = z.infer<typeof pubWrongAnswerGroupSchema>;
export type PubSnapshot = z.infer<typeof pubSnapshotSchema>;

// --- Requests ---

export const createPubRoomRequestSchema = z.strictObject({
  nickname: roomNicknameSchema,
  categories: roomCategoriesSchema,
  questionCount: pubQuestionCountSchema.default(DEFAULT_PUB_QUESTION_COUNT),
  hostPlays: z.boolean().default(true),
});
export const joinPubRoomRequestSchema = z.strictObject({
  nickname: roomNicknameSchema,
  // A guest's locally-seen question ids; ignored for signed-in players (STE-273).
  excludeQuestionIds: excludeQuestionIdsSchema.optional(),
});
export const startPubGameRequestSchema = z.strictObject({
  excludeQuestionIds: excludeQuestionIdsSchema.optional(),
});
// questionId lets the server refuse an answer that arrives after the next
// question has opened.
export const submitPubAnswerRequestSchema = z.strictObject({
  questionId: z.string().min(1),
  answer: pubAnswerTextSchema,
});
export const pausePubGameRequestSchema = z.strictObject({ paused: z.boolean() });
// Names the step being skipped, so a tap that lands just after the clock has
// moved on doesn't skip the following step too.
export const skipPubStepRequestSchema = z.strictObject({
  step: z.enum(['GET_READY', 'QUESTION', 'REVEAL', 'LEADERBOARD']),
  questionIndex: z.number().int().nonnegative(),
});
export const endPubGameRequestSchema = z.strictObject({});
// Another game in the same room, once one has finished.
export const newPubGameRequestSchema = z.strictObject({
  categories: roomCategoriesSchema,
  questionCount: pubQuestionCountSchema,
});
// `answer` is the text of one of the snapshot's wrongAnswerGroups.
export const acceptPubAnswerRequestSchema = z.strictObject({
  questionId: z.string().min(1),
  answer: pubAnswerTextSchema,
});
export const removePubPlayerRequestSchema = z.strictObject({ playerId: z.uuid() });

export type CreatePubRoomRequest = z.input<typeof createPubRoomRequestSchema>;
export type JoinPubRoomRequest = z.infer<typeof joinPubRoomRequestSchema>;
export type StartPubGameRequest = z.infer<typeof startPubGameRequestSchema>;
export type SubmitPubAnswerRequest = z.infer<typeof submitPubAnswerRequestSchema>;
export type PausePubGameRequest = z.infer<typeof pausePubGameRequestSchema>;
export type SkipPubStepRequest = z.infer<typeof skipPubStepRequestSchema>;
export type EndPubGameRequest = z.infer<typeof endPubGameRequestSchema>;
export type NewPubGameRequest = z.infer<typeof newPubGameRequestSchema>;
export type AcceptPubAnswerRequest = z.infer<typeof acceptPubAnswerRequestSchema>;
export type RemovePubPlayerRequest = z.infer<typeof removePubPlayerRequestSchema>;

// --- Responses ---

export const createPubRoomResponseSchema = createRoomResponseSchema;
export const joinPubRoomResponseSchema = z.strictObject({
  playerId: z.uuid(),
  token: z.string().min(1),
  snapshot: pubSnapshotSchema,
});
// Says only that the answer was received, never whether it is right.
export const submitPubAnswerResponseSchema = z.strictObject({ lockedIn: z.literal(true) });
export const pubActionResponseSchema = z.strictObject({ snapshot: pubSnapshotSchema });

export type CreatePubRoomResponse = z.infer<typeof createPubRoomResponseSchema>;
export type JoinPubRoomResponse = z.infer<typeof joinPubRoomResponseSchema>;
export type SubmitPubAnswerResponse = z.infer<typeof submitPubAnswerResponseSchema>;
export type PubActionResponse = z.infer<typeof pubActionResponseSchema>;
