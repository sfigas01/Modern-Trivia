import { normalize, verifyAttempt, type Difficulty, type Question } from '@shared/lib/answers';
import type {
  PubAnswer,
  PubGame,
  PubStanding,
  PubStep,
  PubTimer,
  PubVerdict,
  PubWrongAnswerGroup,
} from '@shared/models/pub';

// Pub mode's scoring and step rules (STE-337). Pure functions: no database, no
// timers, and the caller always passes in the current time.

export const PUB_MAX_POINTS: Record<Difficulty, number> = { Easy: 100, Medium: 200, Hard: 300 };

// Steps not listed have no timer. The reveal waits for the host (STE-346).
export const PUB_STEP_DURATION_MS = {
  // Reading time: the question is up, but nobody can answer yet.
  GET_READY: 10_000,
  QUESTION: 30_000,
  LEADERBOARD: 10_000,
} as const;

export const PUB_FULL_POINTS_MS = 10_000;
// How long after zero an answer still counts, to allow for slow connections.
export const PUB_LATE_ANSWER_MS = 1_500;
export const PUB_LEADERBOARD_EVERY = 5;

type TimedPubStep = keyof typeof PUB_STEP_DURATION_MS;

export interface PubPosition {
  step: PubStep;
  // During REVEAL and LEADERBOARD, the question that has just been played.
  questionIndex: number;
}

export type PubClockState = PubPosition & Pick<PubGame, 'stepDeadlineAt' | 'pausedRemainingMs'>;

type ScoredAnswer = Pick<PubAnswer, 'playerId' | 'verdict' | 'points' | 'answerMs'>;
type SubmittedAnswer = Pick<PubAnswer, 'playerId' | 'answerText' | 'verdict'>;

// --- Scoring ---

/** Full points for 10 s, then a straight fall to half at 30 s, where it stays. */
export function pointsForCorrectAnswer(difficulty: Difficulty, answerMs: number): number {
  const fallMs = PUB_STEP_DURATION_MS.QUESTION - PUB_FULL_POINTS_MS;
  const msIntoFall = Math.min(Math.max(answerMs - PUB_FULL_POINTS_MS, 0), fallMs);
  return Math.round(PUB_MAX_POINTS[difficulty] * (1 - msIntoFall / (2 * fallMs)));
}

export function gradePubAnswer(
  answerText: string,
  question: Question,
  answerMs: number
): { verdict: PubVerdict; points: number } {
  // Only the verdict: verifyAttempt's points go negative for wrong answers.
  const { verdict } = verifyAttempt(answerText, question);
  return {
    verdict,
    points: verdict === 'CORRECT' ? pointsForCorrectAnswer(question.difficulty, answerMs) : 0,
  };
}

// --- Steps and clock ---

export function isTimedStep(step: PubStep): step is TimedPubStep {
  return step in PUB_STEP_DURATION_MS;
}

function startStep(position: PubPosition, now: Date): PubClockState {
  return {
    ...position,
    stepDeadlineAt: isTimedStep(position.step)
      ? new Date(now.getTime() + PUB_STEP_DURATION_MS[position.step])
      : null,
    pausedRemainingMs: null,
  };
}

export function nextPubPosition(
  { step, questionIndex }: PubPosition,
  questionCount: number
): PubPosition {
  switch (step) {
    case 'LOBBY':
      return { step: 'GET_READY', questionIndex: 0 };
    case 'GET_READY':
      return { step: 'QUESTION', questionIndex };
    case 'QUESTION':
      return { step: 'REVEAL', questionIndex };
    case 'REVEAL': {
      const played = questionIndex + 1;
      // The last question goes straight to the final results, so a leaderboard
      // doesn't give away the winner first.
      if (played >= questionCount) return { step: 'FINAL_RESULTS', questionIndex };
      if (played % PUB_LEADERBOARD_EVERY === 0) return { step: 'LEADERBOARD', questionIndex };
      return { step: 'GET_READY', questionIndex: played };
    }
    case 'LEADERBOARD':
      return { step: 'GET_READY', questionIndex: questionIndex + 1 };
    case 'FINAL_RESULTS':
      throw new Error('Cannot advance a finished pub game');
  }
}

/**
 * Moves to the next step, whether because time ran out, everyone answered or the
 * host skipped. The next step always starts running, even from a paused one.
 */
export function advancePubGame(
  current: PubPosition,
  questionCount: number,
  now: Date
): PubClockState {
  return startStep(nextPubPosition(current, questionCount), now);
}

/**
 * When the clock should move the game on, or null if it is paused or untimed.
 * A question stays open past its deadline so that late answers can still arrive.
 */
export function pubStepEndsAt({ step, stepDeadlineAt }: PubClockState): Date | null {
  if (!stepDeadlineAt) return null;
  return step === 'QUESTION'
    ? new Date(stepDeadlineAt.getTime() + PUB_LATE_ANSWER_MS)
    : stepDeadlineAt;
}

export function isPubStepOver(state: PubClockState, now: Date): boolean {
  const endsAt = pubStepEndsAt(state);
  return endsAt !== null && now >= endsAt;
}

/** Pausing a paused game changes nothing, so a double tap is harmless. */
export function pausePubGame(state: PubClockState, now: Date): PubClockState {
  if (!isTimedStep(state.step)) throw new Error(`Cannot pause during ${state.step}`);
  if (!state.stepDeadlineAt) return state;
  return {
    ...state,
    stepDeadlineAt: null,
    pausedRemainingMs: Math.max(state.stepDeadlineAt.getTime() - now.getTime(), 0),
  };
}

/** Resuming a running game changes nothing. */
export function resumePubGame(state: PubClockState, now: Date): PubClockState {
  if (!isTimedStep(state.step)) throw new Error(`Cannot resume during ${state.step}`);
  if (state.pausedRemainingMs === null) return state;
  return {
    ...state,
    stepDeadlineAt: new Date(now.getTime() + state.pausedRemainingMs),
    pausedRemainingMs: null,
  };
}

/** The countdown to show, or null in an untimed step. */
export function pubTimer(state: PubClockState, now: Date): PubTimer | null {
  if (!isTimedStep(state.step)) return null;
  const remainingMs = pausePubGame(state, now).pausedRemainingMs ?? 0;
  return {
    remainingMs,
    durationMs: PUB_STEP_DURATION_MS[state.step],
    paused: state.pausedRemainingMs !== null,
  };
}

/**
 * Time from the question opening to an answer arriving, without pauses. Null if
 * the answer can't be accepted: no question is open, the game is paused, or it is
 * too late.
 */
export function pubAnswerMs(state: PubClockState, arrivedAt: Date): number | null {
  if (state.step !== 'QUESTION' || !state.stepDeadlineAt) return null;
  const msAfterDeadline = arrivedAt.getTime() - state.stepDeadlineAt.getTime();
  if (msAfterDeadline > PUB_LATE_ANSWER_MS) return null;
  return Math.max(PUB_STEP_DURATION_MS.QUESTION + msAfterDeadline, 0);
}

/**
 * Whether a question can end early. `connectedPlayerIds` are the connected players
 * who may answer this question, so not a host who only runs the game. With nobody
 * connected the question runs its full time, giving phones a chance to return.
 */
export function haveAllAnswered(
  connectedPlayerIds: readonly string[],
  answeredPlayerIds: Iterable<string>
): boolean {
  const answered = new Set(answeredPlayerIds);
  return connectedPlayerIds.length > 0 && connectedPlayerIds.every((id) => answered.has(id));
}

// --- Ranking ---

/**
 * Ranks by score, then more correct answers, then less total time on correct
 * answers. Wrong answers' time is left out, because counting it would rank someone
 * who guessed below someone who didn't try. Players level on all three share a rank.
 */
export function rankPubPlayers(
  players: readonly { id: string; nickname: string }[],
  answers: readonly ScoredAnswer[]
): PubStanding[] {
  const totals = new Map(
    players.map((player) => [player.id, { player, score: 0, correctCount: 0, correctMs: 0 }])
  );
  for (const answer of answers) {
    const total = totals.get(answer.playerId);
    if (!total || answer.verdict !== 'CORRECT') continue;
    total.score += answer.points;
    total.correctCount += 1;
    total.correctMs += answer.answerMs;
  }

  const standings: PubStanding[] = [];
  const sorted = Array.from(totals.values()).sort(compareTotals);
  sorted.forEach((total, index) => {
    const tiedWithPrevious = index > 0 && compareTotals(sorted[index - 1], total) === 0;
    standings.push({
      rank: tiedWithPrevious ? standings[index - 1].rank : index + 1,
      playerId: total.player.id,
      nickname: total.player.nickname,
      score: total.score,
      correctCount: total.correctCount,
    });
  });
  return standings;
}

interface RankingTotals {
  score: number;
  correctCount: number;
  correctMs: number;
}

function compareTotals(a: RankingTotals, b: RankingTotals): number {
  return b.score - a.score || b.correctCount - a.correctCount || a.correctMs - b.correctMs;
}

// --- Disputed answers ---

// Ignores case, punctuation and articles, like the answer checker. An answer made
// only of those (such as "?" or "the") keeps its own text, so they don't all match.
function answerKey(answerText: string): string {
  return normalize(answerText) || answerText.trim().toLowerCase();
}

/** One question's wrong answers for the host to choose from, most common first. */
export function groupWrongAnswers(answers: readonly SubmittedAnswer[]): PubWrongAnswerGroup[] {
  const groups = new Map<string, PubWrongAnswerGroup>();
  for (const { playerId, answerText, verdict } of answers) {
    if (verdict !== 'INCORRECT') continue;
    const key = answerKey(answerText);
    const group = groups.get(key);
    if (group) group.playerIds.push(playerId);
    else groups.set(key, { answer: answerText, playerIds: [playerId] });
  }
  return Array.from(groups.values()).sort((a, b) => b.playerIds.length - a.playerIds.length);
}

/**
 * Accepts one wrong answer for everyone who typed it, with points at each player's
 * original speed. Takes one question's answers and returns only the changed ones,
 * so accepting the same answer twice changes nothing.
 */
export function acceptWrongAnswer<T extends SubmittedAnswer & ScoredAnswer>(
  answers: readonly T[],
  acceptedAnswer: string,
  difficulty: Difficulty
): T[] {
  const acceptedKey = answerKey(acceptedAnswer);
  return answers
    .filter(
      (answer) => answer.verdict === 'INCORRECT' && answerKey(answer.answerText) === acceptedKey
    )
    .map((answer) => ({
      ...answer,
      verdict: 'CORRECT',
      points: pointsForCorrectAnswer(difficulty, answer.answerMs),
    }));
}
