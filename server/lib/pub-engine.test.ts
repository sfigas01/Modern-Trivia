import { describe, expect, it } from 'vitest';

import type { Difficulty, Question } from '@shared/lib/answers';
import type { PubStep, PubVerdict } from '@shared/models/pub';

import {
  acceptWrongAnswer,
  advancePubGame,
  gradePubAnswer,
  groupWrongAnswers,
  haveAllAnswered,
  isPubStepOver,
  nextPubPosition,
  pausePubGame,
  pointsForCorrectAnswer,
  pubAnswerMs,
  pubStepEndsAt,
  pubTimer,
  rankPubPlayers,
  resumePubGame,
  type PubClockState,
} from './pub-engine';

const start = new Date('2026-12-24T20:00:00.000Z');
const after = (ms: number) => new Date(start.getTime() + ms);

const openQuestion = advancePubGame({ step: 'GET_READY', questionIndex: 0 }, 20, start);
const lobby: PubClockState = {
  step: 'LOBBY',
  questionIndex: 0,
  stepDeadlineAt: null,
  pausedRemainingMs: null,
};

const question = (difficulty: Difficulty): Question => ({
  id: 'question-1',
  category: 'History & Geography',
  difficulty,
  question: 'What is the capital of Canada?',
  answer: 'Ottawa',
  explanation: 'Ottawa is the federal capital.',
  pillar: 'GlobalEh',
  tags: [],
});

const answer = (
  playerId: string,
  answerText: string,
  verdict: PubVerdict,
  points: number,
  answerMs: number
) => ({ playerId, answerText, verdict, points, answerMs });

describe('scoring', () => {
  it.each<[Difficulty, number, number]>([
    ['Easy', 0, 100],
    ['Easy', 10_000, 100],
    ['Easy', 20_000, 75],
    ['Easy', 30_000, 50],
    ['Medium', 0, 200],
    ['Medium', 10_000, 200],
    ['Medium', 20_000, 150],
    ['Medium', 30_000, 100],
    ['Hard', 0, 300],
    ['Hard', 10_000, 300],
    ['Hard', 20_000, 225],
    ['Hard', 30_000, 150],
  ])('%s at %i ms scores %i', (difficulty, answerMs, points) => {
    expect(pointsForCorrectAnswer(difficulty, answerMs)).toBe(points);
    expect(gradePubAnswer('ottawa', question(difficulty), answerMs)).toEqual({
      verdict: 'CORRECT',
      points,
    });
    expect(gradePubAnswer('Toronto', question(difficulty), answerMs)).toEqual({
      verdict: 'INCORRECT',
      points: 0,
    });
  });

  it('costs 2.5% a second after 10 s, in whole points', () => {
    expect(pointsForCorrectAnswer('Medium', 13_000)).toBe(185);
    expect(pointsForCorrectAnswer('Easy', 11_000)).toBe(98);
  });

  it('scores a late answer the same as one at 30 s', () => {
    expect(pointsForCorrectAnswer('Easy', 31_500)).toBe(50);
    expect(pointsForCorrectAnswer('Medium', 31_500)).toBe(100);
    expect(pointsForCorrectAnswer('Hard', 31_500)).toBe(150);
  });
});

describe('answer timing', () => {
  it('measures from the question opening', () => {
    expect(pubAnswerMs(openQuestion, start)).toBe(0);
    expect(pubAnswerMs(openQuestion, after(12_345))).toBe(12_345);
  });

  it('accepts answers until 1.5 s after zero', () => {
    expect(pubAnswerMs(openQuestion, after(31_500))).toBe(31_500);
    expect(pubAnswerMs(openQuestion, after(31_501))).toBeNull();
  });

  it('refuses answers outside a question or while paused', () => {
    const reveal = advancePubGame(openQuestion, 20, after(5_000));
    expect(pubAnswerMs(reveal, after(5_100))).toBeNull();
    expect(pubAnswerMs(pausePubGame(openQuestion, after(5_000)), after(5_100))).toBeNull();
  });

  it('never goes below zero if the clock moves back', () => {
    expect(pubAnswerMs(openQuestion, after(-50))).toBe(0);
  });
});

describe('step order', () => {
  function play(questionCount: number) {
    const steps: string[] = [];
    let position: { step: PubStep; questionIndex: number } = { step: 'LOBBY', questionIndex: 0 };
    while (position.step !== 'FINAL_RESULTS') {
      position = nextPubPosition(position, questionCount);
      steps.push(`${position.step} ${position.questionIndex}`);
    }
    return steps;
  }

  it('runs get ready, question and reveal for each question', () => {
    expect(play(10).slice(0, 4)).toEqual(['GET_READY 0', 'QUESTION 0', 'REVEAL 0', 'GET_READY 1']);
  });

  it.each([
    [10, ['LEADERBOARD 4']],
    [20, ['LEADERBOARD 4', 'LEADERBOARD 9', 'LEADERBOARD 14']],
  ])(
    'in a %i-question game, shows a leaderboard every 5 questions except the last',
    (count, leaderboards) => {
      const steps = play(count);
      expect(steps.filter((step) => step.startsWith('QUESTION'))).toHaveLength(count);
      expect(steps.filter((step) => step.startsWith('LEADERBOARD'))).toEqual(leaderboards);
      expect(steps.slice(-2)).toEqual([`REVEAL ${count - 1}`, `FINAL_RESULTS ${count - 1}`]);
      expect(steps[steps.indexOf('LEADERBOARD 4') + 1]).toBe('GET_READY 5');
    }
  );

  it('refuses to go past the final results', () => {
    expect(() => nextPubPosition({ step: 'FINAL_RESULTS', questionIndex: 9 }, 10)).toThrow(
      'finished'
    );
  });
});

describe('step clock', () => {
  it.each<[PubStep, number, PubStep, number]>([
    ['LOBBY', 0, 'GET_READY', 10_000],
    ['GET_READY', 0, 'QUESTION', 30_000],
    ['REVEAL', 4, 'LEADERBOARD', 10_000],
  ])('after %s (question %i), %s lasts %i ms', (step, questionIndex, next, duration) => {
    const state = advancePubGame({ step, questionIndex }, 20, start);
    expect(state.step).toBe(next);
    expect(state.stepDeadlineAt).toEqual(after(duration));
    expect(pubTimer(state, after(1_000))).toEqual({
      remainingMs: duration - 1_000,
      durationMs: duration,
      paused: false,
    });
  });

  it('has no timer in the lobby, the reveal or the final results', () => {
    const reveal = advancePubGame(openQuestion, 20, start);
    const final = advancePubGame({ step: 'REVEAL', questionIndex: 9 }, 10, start);
    for (const state of [lobby, reveal, final]) {
      expect(state.stepDeadlineAt).toBeNull();
      expect(pubTimer(state, start)).toBeNull();
      expect(pubStepEndsAt(state)).toBeNull();
      expect(isPubStepOver(state, after(1_000_000))).toBe(false);
    }
  });

  it('keeps a question open for late answers, showing zero', () => {
    expect(isPubStepOver(openQuestion, after(31_499))).toBe(false);
    expect(pubTimer(openQuestion, after(31_000))?.remainingMs).toBe(0);
    expect(isPubStepOver(openQuestion, after(31_500))).toBe(true);
  });

  it('ends other steps exactly at their deadline', () => {
    const leaderboard = advancePubGame({ step: 'REVEAL', questionIndex: 4 }, 20, start);
    expect(isPubStepOver(leaderboard, after(9_999))).toBe(false);
    expect(isPubStepOver(leaderboard, after(10_000))).toBe(true);
  });
});

describe('pause and resume', () => {
  const paused = pausePubGame(openQuestion, after(12_000));

  it('freezes the countdown however long the pause lasts', () => {
    expect(paused).toMatchObject({ stepDeadlineAt: null, pausedRemainingMs: 18_000 });
    expect(pubTimer(paused, after(500_000))).toEqual({
      remainingMs: 18_000,
      durationMs: 30_000,
      paused: true,
    });
    expect(isPubStepOver(paused, after(500_000))).toBe(false);
  });

  it('leaves the pause out of answer times', () => {
    const resumed = resumePubGame(paused, after(60_000));
    expect(resumed).toMatchObject({ stepDeadlineAt: after(78_000), pausedRemainingMs: null });
    expect(pubAnswerMs(resumed, after(63_000))).toBe(15_000);

    const again = resumePubGame(pausePubGame(resumed, after(65_000)), after(100_000));
    expect(pubAnswerMs(again, after(103_000))).toBe(20_000);
  });

  it('never stores negative time when paused after zero', () => {
    expect(pausePubGame(openQuestion, after(31_000)).pausedRemainingMs).toBe(0);
  });

  it('ignores a repeated pause or resume', () => {
    expect(pausePubGame(paused, after(20_000))).toEqual(paused);
    expect(resumePubGame(openQuestion, after(20_000))).toEqual(openQuestion);
  });

  it('refuses in untimed steps', () => {
    expect(() => pausePubGame(lobby, start)).toThrow('LOBBY');
    expect(() => resumePubGame(lobby, start)).toThrow('LOBBY');
  });

  it('starts the next step running when a paused step is skipped', () => {
    const reading = advancePubGame({ step: 'LOBBY', questionIndex: 0 }, 20, start);
    expect(advancePubGame(pausePubGame(reading, after(2_000)), 20, after(60_000))).toEqual({
      step: 'QUESTION',
      questionIndex: 0,
      stepDeadlineAt: after(90_000),
      pausedRemainingMs: null,
    });
  });
});

describe('early finish', () => {
  it('waits for every connected player', () => {
    expect(haveAllAnswered(['a', 'b'], ['a'])).toBe(false);
    expect(haveAllAnswered(['a', 'b'], ['b', 'a'])).toBe(true);
  });

  it('ignores answers from players who have since dropped', () => {
    expect(haveAllAnswered(['a'], ['a', 'dropped'])).toBe(true);
    expect(haveAllAnswered(['a'], ['dropped'])).toBe(false);
  });

  it('does not end when nobody is connected', () => {
    expect(haveAllAnswered([], [])).toBe(false);
  });
});

describe('ranking', () => {
  const [ann, ben, cat] = ['Ann', 'Ben', 'Cat'].map((nickname) => ({
    id: nickname.toLowerCase(),
    nickname,
  }));
  const ranks = (...args: Parameters<typeof rankPubPlayers>) =>
    rankPubPlayers(...args).map(({ rank, playerId }) => [rank, playerId]);

  it('ranks by score and totals each player, including those with no answers', () => {
    const standings = rankPubPlayers(
      [ann, ben, cat],
      [
        answer('ben', 'x', 'CORRECT', 200, 5_000),
        answer('ben', 'x', 'CORRECT', 75, 20_000),
        answer('cat', 'x', 'CORRECT', 300, 5_000),
        answer('removed', 'x', 'CORRECT', 300, 1_000),
      ]
    );
    expect(standings).toEqual([
      { rank: 1, playerId: 'cat', nickname: 'Cat', score: 300, correctCount: 1 },
      { rank: 2, playerId: 'ben', nickname: 'Ben', score: 275, correctCount: 2 },
      { rank: 3, playerId: 'ann', nickname: 'Ann', score: 0, correctCount: 0 },
    ]);
  });

  it('breaks a tied score by correct answers, even if slower', () => {
    expect(
      ranks(
        [ann, ben],
        [
          answer('ann', 'x', 'CORRECT', 200, 1_000),
          answer('ben', 'x', 'CORRECT', 100, 9_000),
          answer('ben', 'x', 'CORRECT', 100, 9_000),
        ]
      )
    ).toEqual([
      [1, 'ben'],
      [2, 'ann'],
    ]);
  });

  it('then breaks it by time on correct answers, without penalising wrong guesses', () => {
    expect(
      ranks(
        [ann, ben],
        [
          answer('ann', 'x', 'CORRECT', 100, 6_000),
          answer('ben', 'x', 'CORRECT', 100, 5_000),
          answer('ben', 'x', 'INCORRECT', 0, 29_000),
        ]
      )
    ).toEqual([
      [1, 'ben'],
      [2, 'ann'],
    ]);
  });

  it('shares a rank when everything is level, and skips the next one', () => {
    expect(
      ranks(
        [ann, ben, cat],
        [answer('ben', 'x', 'CORRECT', 100, 5_000), answer('cat', 'x', 'CORRECT', 100, 5_000)]
      )
    ).toEqual([
      [1, 'ben'],
      [1, 'cat'],
      [3, 'ann'],
    ]);
  });
});

describe('disputed answers', () => {
  const answers = [
    answer('a', 'Bytown', 'INCORRECT', 0, 4_000),
    answer('b', 'Toronto', 'INCORRECT', 0, 5_000),
    answer('c', 'the bytown!', 'INCORRECT', 0, 20_000),
    answer('d', 'Ottawa', 'CORRECT', 200, 6_000),
    answer('e', 'BYTOWN', 'INCORRECT', 0, 31_200),
  ];

  it('groups matching wrong answers, most common first', () => {
    expect(groupWrongAnswers([answers[1], answers[0], ...answers.slice(2)])).toEqual([
      { answer: 'Bytown', playerIds: ['a', 'c', 'e'] },
      { answer: 'Toronto', playerIds: ['b'] },
    ]);
  });

  it('gives everyone in the group points at their original speed', () => {
    const [group] = groupWrongAnswers(answers);
    expect(acceptWrongAnswer(answers, group.answer, 'Medium')).toEqual([
      answer('a', 'Bytown', 'CORRECT', 200, 4_000),
      answer('c', 'the bytown!', 'CORRECT', 150, 20_000),
      answer('e', 'BYTOWN', 'CORRECT', 100, 31_200),
    ]);
  });

  it('changes nothing the second time', () => {
    const accepted = acceptWrongAnswer(answers, 'Bytown', 'Medium');
    expect(acceptWrongAnswer(accepted, 'Bytown', 'Medium')).toEqual([]);
  });

  it('keeps answers with no letters or digits left apart', () => {
    const odd = [
      answer('a', '?', 'INCORRECT', 0, 1_000),
      answer('b', 'the', 'INCORRECT', 0, 1_000),
    ];
    expect(groupWrongAnswers(odd)).toHaveLength(2);
    expect(acceptWrongAnswer(odd, '?', 'Easy')).toHaveLength(1);
  });
});
