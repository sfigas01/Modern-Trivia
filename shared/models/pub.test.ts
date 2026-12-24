import { describe, expect, it } from 'vitest';

import {
  createPubRoomRequestSchema,
  joinPubRoomRequestSchema,
  pubSnapshotSchema,
  skipPubStepRequestSchema,
  submitPubAnswerRequestSchema,
  submitPubAnswerResponseSchema,
} from './pub';

const HOST_ID = '10000000-0000-4000-8000-000000000001';
const PLAYER_ID = '10000000-0000-4000-8000-000000000002';

const base = {
  mode: 'pub',
  code: 'K7MPX',
  sentAt: 1_790_000_000_000,
  version: 3,
  categories: ['All'],
  questionCount: 20,
  players: [
    { id: HOST_ID, nickname: 'Host', isHost: true, presence: 'online' },
    { id: PLAYER_ID, nickname: 'Player', isHost: false, presence: 'away' },
  ],
  viewer: { playerId: PLAYER_ID, isHost: false, isPlaying: true },
};
const timed = {
  ...base,
  questionIndex: 6,
  timer: { remainingMs: 18_000, durationMs: 30_000, paused: false },
};
const preview = { category: 'History & Geography', difficulty: 'Medium', maxPoints: 200 };
const openQuestion = { ...preview, id: 'q-1', question: 'Example question?' };
const standing = {
  rank: 1,
  playerId: PLAYER_ID,
  nickname: 'Player',
  score: 170,
  correctCount: 1,
};
const myResult = {
  submittedAnswer: 'Example',
  verdict: 'CORRECT',
  points: 170,
  answerMs: 16_000,
};

const lobby = { ...base, step: 'LOBBY' };
const getReady = { ...timed, step: 'GET_READY', question: openQuestion };
const question = {
  ...timed,
  step: 'QUESTION',
  question: openQuestion,
  answeredCount: 1,
  lockedIn: true,
};
const reveal = {
  ...base,
  questionIndex: timed.questionIndex,
  step: 'REVEAL',
  question: { ...openQuestion, answer: 'Example', explanation: 'Because.' },
  correctPlayerIds: [PLAYER_ID],
  top: [standing],
  myResult,
  myStanding: standing,
  wrongAnswerGroups: null,
};
const leaderboard = { ...timed, step: 'LEADERBOARD', top: [standing], myStanding: standing };
const finalResults = {
  ...base,
  step: 'FINAL_RESULTS',
  standings: [standing],
  myStanding: standing,
};

const accepts = (snapshot: unknown) => pubSnapshotSchema.safeParse(snapshot).success;

describe('pub snapshot', () => {
  it.each([
    ['LOBBY', lobby],
    ['GET_READY', getReady],
    ['QUESTION', question],
    ['REVEAL', reveal],
    ['LEADERBOARD', leaderboard],
    ['FINAL_RESULTS', finalResults],
  ])('accepts a valid %s message', (_step, snapshot) => {
    expect(pubSnapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it('accepts a shared screen, which has no viewer', () => {
    expect(accepts({ ...question, viewer: null, lockedIn: null })).toBe(true);
  });

  describe.each([
    ['LOBBY', lobby],
    ['GET_READY', getReady],
    ['QUESTION', question],
  ])('before the reveal (%s)', (_step, snapshot) => {
    it.each([
      ['answer', 'Example'],
      ['verdict', 'CORRECT'],
      ['correctPlayerIds', [PLAYER_ID]],
      ['myResult', myResult],
      ['myStanding', standing],
      ['top', [standing]],
      ['standings', [standing]],
      ['wrongAnswerGroups', [{ answer: 'Wrong', playerIds: [PLAYER_ID] }]],
    ])('rejects %s', (key, value) => {
      expect(accepts({ ...snapshot, [key]: value })).toBe(false);
    });

    it.each([
      ['verdict', 'CORRECT'],
      ['score', 170],
      ['points', 170],
    ])('rejects %s on a player', (key, value) => {
      const [first, ...rest] = snapshot.players;
      expect(accepts({ ...snapshot, players: [{ ...first, [key]: value }, ...rest] })).toBe(false);
    });
  });

  it.each([
    ['answer', 'Example'],
    ['acceptableAnswers', ['Example']],
    ['explanation', 'Because.'],
    ['sourceUrl', 'https://example.com/Example'],
    ['tags', ['example']],
  ])('rejects %s on the question before the reveal', (key, value) => {
    expect(accepts({ ...getReady, question: { ...openQuestion, [key]: value } })).toBe(false);
    expect(accepts({ ...question, question: { ...openQuestion, [key]: value } })).toBe(false);
  });

  it('has no timer on the reveal, which waits for the host', () => {
    expect(accepts({ ...reveal, timer: timed.timer })).toBe(false);
  });

  it('sends grouped wrong answers to the host only', () => {
    const wrongAnswerGroups = [{ answer: 'Wrong', playerIds: [PLAYER_ID] }];
    const hostViewer = { playerId: HOST_ID, isHost: true, isPlaying: false };

    expect(accepts({ ...reveal, viewer: hostViewer, wrongAnswerGroups })).toBe(true);
    expect(accepts({ ...reveal, wrongAnswerGroups })).toBe(false);
    expect(accepts({ ...reveal, viewer: null, wrongAnswerGroups })).toBe(false);
  });

  it('allows 20 players and rejects 21', () => {
    const players = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        nickname: `Player ${index}`,
        isHost: index === 0,
        presence: 'online',
      }));

    expect(accepts({ ...lobby, players: players(20) })).toBe(true);
    expect(accepts({ ...lobby, players: players(21) })).toBe(false);
  });

  it('rejects a question index past the end of the game', () => {
    expect(accepts({ ...question, questionIndex: 19 })).toBe(true);
    expect(accepts({ ...question, questionIndex: 20 })).toBe(false);
  });
});

describe('pub requests and responses', () => {
  it('defaults to 20 questions with the host playing', () => {
    expect(createPubRoomRequestSchema.parse({ nickname: 'Host', categories: ['All'] })).toEqual({
      nickname: 'Host',
      categories: ['All'],
      questionCount: 20,
      hostPlays: true,
    });
  });

  it('allows only 10, 20 or 30 questions', () => {
    const parse = (questionCount: number) =>
      createPubRoomRequestSchema.safeParse({
        nickname: 'Host',
        categories: ['All'],
        questionCount,
      }).success;

    expect([10, 20, 30].map(parse)).toEqual([true, true, true]);
    expect([5, 15, 40].map(parse)).toEqual([false, false, false]);
  });

  it('trims answers and rejects blank or oversized ones', () => {
    const parse = (answer: string) =>
      submitPubAnswerRequestSchema.safeParse({ questionId: 'q-1', answer });

    expect(parse('  Example ').data?.answer).toBe('Example');
    expect(parse('   ').success).toBe(false);
    expect(parse('a'.repeat(200)).success).toBe(true);
    expect(parse('a'.repeat(201)).success).toBe(false);
  });

  it('rejects a phone reporting its own answer time', () => {
    expect(
      submitPubAnswerRequestSchema.safeParse({ questionId: 'q-1', answer: 'A', answerMs: 1 })
        .success
    ).toBe(false);
  });

  it('confirms an answer without a verdict or points', () => {
    expect(submitPubAnswerResponseSchema.safeParse({ lockedIn: true }).success).toBe(true);
    for (const leak of [{ verdict: 'CORRECT' }, { points: 100 }]) {
      expect(submitPubAnswerResponseSchema.safeParse({ lockedIn: true, ...leak }).success).toBe(
        false
      );
    }
  });

  it('skips only steps that run on the clock', () => {
    const parse = (step: string) =>
      skipPubStepRequestSchema.safeParse({ step, questionIndex: 0 }).success;

    expect(parse('REVEAL')).toBe(true);
    expect(parse('LOBBY')).toBe(false);
    expect(parse('FINAL_RESULTS')).toBe(false);
  });

  it('rejects duplicate seen-question ids when joining', () => {
    expect(
      joinPubRoomRequestSchema.safeParse({
        nickname: 'Player',
        excludeQuestionIds: ['q-1', 'q-1'],
      }).success
    ).toBe(false);
  });
});
