import { EventEmitter } from 'node:events';

import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { pubAnswers, type PubStep } from '@shared/models/pub';
import type { Question, Room, RoomPlayer } from '@shared/schema';

import { buildPubSnapshot, duePubStep, pubQuestionsOpened, type PubState } from './pub-state';
import { PubStreams } from './pub-stream';

const now = new Date('2026-12-24T20:00:00.000Z');
const HOST = '22222222-2222-4222-8222-222222222222';
const ANA = '33333333-3333-4333-8333-333333333333';
const LATE = '44444444-4444-4444-8444-444444444444';
const online = () => true;
const offline = () => false;

function member(id: string, overrides: Partial<RoomPlayer> = {}): RoomPlayer {
  return {
    id,
    nickname: id.slice(0, 4),
    isHost: id === HOST,
    questionCount: 0,
    lastSeenAt: now,
    leftAt: null,
    ...overrides,
  } as RoomPlayer;
}

function answer(playerId: string, verdict: 'CORRECT' | 'INCORRECT') {
  return {
    id: `answer-${playerId}`,
    roomId: 'room',
    questionId: 'q-1',
    playerId,
    answerText: verdict === 'CORRECT' ? 'Hidden answer' : 'Typed guess',
    arrivedAt: now,
    answerMs: 4_000,
    verdict,
    points: verdict === 'CORRECT' ? 200 : 0,
  } satisfies typeof pubAnswers.$inferSelect;
}

function state(step: PubStep, overrides: Partial<PubState> = {}): PubState {
  const timed = step !== 'LOBBY' && step !== 'FINAL_RESULTS';
  return {
    room: {
      id: 'room',
      code: 'ABCD2',
      version: 7,
      category: 'Sports,Technology',
      questionIds: ['q-1', 'q-2'],
      currentQuestionIndex: 0,
    } as Room,
    game: {
      roomId: 'room',
      step,
      stepDeadlineAt: timed ? new Date(now.getTime() + 5_000) : null,
      pausedRemainingMs: null,
      questionCount: 10,
      hostPlays: true,
    },
    members: [member(HOST), member(ANA)],
    question: {
      id: 'q-1',
      category: 'Sports',
      difficulty: 'Medium',
      question: 'What is it?',
      answer: 'Hidden answer',
      explanation: 'Hidden reason',
      tags: ['hidden-tag'],
      sourceName: 'Hidden source',
    } as unknown as Question,
    answers: [answer(HOST, 'CORRECT'), answer(ANA, 'INCORRECT')],
    ...overrides,
  };
}

describe('buildPubSnapshot', () => {
  it.each(['LOBBY', 'GET_READY', 'QUESTION'] as const)(
    'gives nothing away to anyone during %s',
    (step) => {
      for (const viewer of [null, HOST, ANA]) {
        const text = JSON.stringify(buildPubSnapshot(state(step), viewer, online, now));
        expect(text).not.toMatch(/hidden|typed guess|correct|score|verdict/i);
        if (step === 'LOBBY') expect(text).not.toContain('What is it?');
      }
    }
  );

  it('shows wrong answers to the host only', () => {
    const view = (viewer: string | null) => buildPubSnapshot(state('REVEAL'), viewer, online, now);
    expect(view(HOST)).toMatchObject({
      correctPlayerIds: [HOST],
      wrongAnswerGroups: [{ answer: 'Typed guess', playerIds: [ANA] }],
    });
    expect(view(ANA)).toMatchObject({ wrongAnswerGroups: null, myStanding: { rank: 2 } });
    expect(view(null)).toMatchObject({ wrongAnswerGroups: null, myResult: null, viewer: null });
  });

  it('leaves a host who only runs the game out of the players', () => {
    const running = state('QUESTION', { answers: [] });
    running.game.hostPlays = false;
    expect(buildPubSnapshot(running, HOST, online, now)).toMatchObject({
      players: [{ id: ANA }],
      viewer: { isHost: true, isPlaying: false },
      lockedIn: null,
    });
  });

  it('marks a dropped phone away for 20 seconds, then stale', () => {
    const presenceAfter = (ms: number) =>
      buildPubSnapshot(state('LOBBY'), null, offline, new Date(now.getTime() + ms)).players[0]
        .presence;
    expect(presenceAfter(19_999)).toBe('away');
    expect(presenceAfter(20_000)).toBe('stale');
  });
});

describe('duePubStep', () => {
  const later = (ms: number) => new Date(now.getTime() + ms);
  const waiting = () => state('QUESTION', { answers: [answer(HOST, 'CORRECT')] });

  it('ends a question when everyone connected has answered', () => {
    expect(duePubStep(state('QUESTION'), online, now)).toMatchObject({ step: 'REVEAL' });
    expect(duePubStep(waiting(), online, now)).toBeNull();
  });

  it('waits 20 seconds for a dropped phone', () => {
    const game = waiting();
    game.game.stepDeadlineAt = later(30_000);
    const hostOnly = (id: string) => id === HOST;
    expect(duePubStep(game, hostOnly, later(19_999))).toBeNull();
    expect(duePubStep(game, hostOnly, later(20_000))).toMatchObject({ step: 'REVEAL' });
  });

  it("doesn't wait for someone who joined during the question", () => {
    const questionCount = pubQuestionsOpened({
      step: 'QUESTION',
      questionIndex: 0,
      stepDeadlineAt: now,
      pausedRemainingMs: null,
    });
    const game = state('QUESTION');
    game.members.push(member(LATE, { questionCount }));
    expect(duePubStep(game, online, now)).toMatchObject({ step: 'REVEAL' });
    expect(buildPubSnapshot(game, LATE, online, now)).toMatchObject({
      lockedIn: null,
      viewer: { isPlaying: true },
    });

    game.room.currentQuestionIndex = 1;
    expect(buildPubSnapshot(game, LATE, online, now)).toMatchObject({ lockedIn: false });
  });

  it('stays put while paused, and moves on 1.5 s after the deadline', () => {
    const paused = state('QUESTION');
    Object.assign(paused.game, { stepDeadlineAt: null, pausedRemainingMs: 0 });
    expect(duePubStep(paused, online, later(60_000))).toBeNull();
    expect(duePubStep(waiting(), online, later(6_499))).toBeNull();
    expect(duePubStep(waiting(), online, later(6_500))).toMatchObject({ step: 'REVEAL' });
  });
});

class FakeResponse extends EventEmitter {
  text = '';
  writableEnded = false;
  destroyed = false;
  writableLength = 0;
  finishes = true;
  writeHead = vi.fn();
  flushHeaders = vi.fn();
  write(text: string) {
    this.text += text;
  }
  end() {
    this.writableEnded = true;
    if (this.finishes) this.destroy();
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('close');
  }
}

describe('PubStreams', () => {
  function open(streams: PubStreams, playerId: string | null) {
    const res = new FakeResponse();
    const onClose = vi.fn();
    streams.open(res as unknown as Response, 'room', playerId, onClose);
    return { res, onClose };
  }

  it('sends each state once, and starts a new stream with the current one', () => {
    const streams = new PubStreams();
    const first = open(streams, ANA);
    streams.send(state('LOBBY'), now);
    streams.send(state('LOBBY'), now);
    expect(first.res.text.match(/event: snapshot/g)).toHaveLength(1);

    const second = open(streams, ANA);
    streams.send(state('LOBBY'), now);
    expect(second.res.text).toContain('event: snapshot\ndata: {');
    expect(first.res.text.match(/event: snapshot/g)).toHaveLength(1);

    // A phone that reconnected is still connected when its old stream closes.
    first.res.destroy();
    expect(first.onClose).toHaveBeenCalledOnce();
    expect(streams.hasPlayer(ANA)).toBe(true);
    second.res.destroy();
    expect(streams.hasPlayer(ANA)).toBe(false);
  });

  it('closes the stream of a removed player', () => {
    const streams = new PubStreams();
    const removed = open(streams, LATE);
    const screen = open(streams, null);
    streams.send(state('LOBBY'), now);
    expect(removed.res).toMatchObject({ writableEnded: true, text: '' });
    expect(screen.res.writableEnded).toBe(false);
  });

  // Safari can hold a small message back until more data arrives (STE-345).
  it('follows each snapshot with comments that push it out, until the stream closes', async () => {
    vi.useFakeTimers();
    try {
      const streams = new PubStreams();
      const { res } = open(streams, ANA);
      const comments = () => res.text.match(/^: +$/gm)?.length ?? 0;
      streams.send(state('LOBBY'), now);
      expect(comments()).toBe(0);
      await vi.advanceTimersByTimeAsync(100);
      expect(comments()).toBe(1);
      await vi.advanceTimersByTimeAsync(300);
      expect(comments()).toBe(2);
      res.destroy();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops a connection that has stopped reading', () => {
    const streams = new PubStreams();
    const { res } = open(streams, ANA);
    res.writableLength = 2_000_000;
    streams.ping();
    expect(res).toMatchObject({ destroyed: true, text: '' });
  });

  it('cuts off a stream that does not finish closing', async () => {
    vi.useFakeTimers();
    try {
      const streams = new PubStreams();
      const { res } = open(streams, ANA);
      res.finishes = false;
      const closed = streams.close();
      expect(res.destroyed).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      await closed;
      expect(res.destroyed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
