/**
 * Fair marking eval (STE-349): does the game accept fair answers and refuse wrong ones?
 *
 * Pure logic. It calls the same `verifyAttempt` the game uses. Results hold ids and counts only,
 * never a question, an answer or what a player typed, so they are safe to show the owner.
 */
import { normalize, verifyAttempt, type Question } from '../../shared/lib/answers';
import { REVIEW_NOTE_PREFIX } from './close-disputes';

export interface MarkingCase {
  id: string;
  answer: string;
  acceptableAnswers: string[];
  typed: string;
  /** Should the game accept what was typed? */
  fair: boolean;
  /** Why the case is here. */
  pattern: string;
  /** The game gets this one wrong today. Remove the flag once it is fixed. */
  knownGap?: boolean;
}

export interface MarkingScore {
  fair: number;
  fairAccepted: number;
  wrong: number;
  wrongRefused: number;
  /** Cases the game gets wrong, by id. */
  failures: string[];
  /** Failures not marked as known gaps: something got worse. */
  regressions: string[];
  /** Known gaps that now pass: remove the flag so they stay fixed. */
  fixedGaps: string[];
}

type Markable = Pick<Question, 'id' | 'answer'> & { acceptableAnswers?: string[] | null };

export function accepts(question: Markable, typed: string): boolean {
  const full: Question = {
    category: '',
    difficulty: 'Medium',
    question: '',
    explanation: '',
    pillar: '',
    tags: [],
    id: question.id,
    answer: question.answer,
    acceptableAnswers: question.acceptableAnswers ?? [],
  };
  return verifyAttempt(typed, full).verdict === 'CORRECT';
}

export function scoreMarking(cases: MarkingCase[]): MarkingScore {
  const score: MarkingScore = {
    fair: 0,
    fairAccepted: 0,
    wrong: 0,
    wrongRefused: 0,
    failures: [],
    regressions: [],
    fixedGaps: [],
  };
  for (const c of cases) {
    const accepted = accepts(c, c.typed);
    if (c.fair) {
      score.fair++;
      if (accepted) score.fairAccepted++;
    } else {
      score.wrong++;
      if (!accepted) score.wrongRefused++;
    }
    const passed = accepted === c.fair;
    if (!passed) score.failures.push(c.id);
    if (!passed && !c.knownGap) score.regressions.push(c.id);
    if (passed && c.knownGap) score.fixedGaps.push(c.id);
  }
  return score;
}

export interface ReplayDispute {
  id: string;
  questionId: string;
  questionText: string;
  correctAnswer: string;
  submittedAnswer: string | null;
  status: string;
  outcome?: string | null;
  resolutionNote?: string | null;
}

export interface ReplayQuestion extends Markable {
  question: string;
  status: string;
}

export interface ReplayResult {
  /** Disputes a person has ruled on, about a question that hasn't changed since. */
  ruled: number;
  matching: number;
  /** The room or the owner accepted the answer, and the game still refuses it. */
  stillRefused: Array<{ disputeId: string; questionId: string }>;
  /** The room or the owner refused the answer, and the game accepts it. */
  wronglyAccepted: Array<{ disputeId: string; questionId: string }>;
  /** The question was rewritten or retired, so the dispute no longer tests anything. */
  outOfDate: number;
  /** Nobody has ruled on it yet. */
  waiting: number;
}

/**
 * What a person decided. The owner's decision wins over the room's vote. Closing a dispute after
 * reviewing its question is not a decision on the answer, so then only the vote counts.
 */
export function ruling(dispute: ReplayDispute): 'accept' | 'refuse' | null {
  if (!dispute.resolutionNote?.startsWith(REVIEW_NOTE_PREFIX)) {
    if (dispute.status === 'resolved') return 'accept';
    if (dispute.status === 'rejected') return 'refuse';
  }
  if (dispute.outcome === 'approved') return 'accept';
  if (dispute.outcome === 'rejected') return 'refuse';
  return null;
}

export function replayDisputes(
  disputes: ReplayDispute[],
  questions: Map<string, ReplayQuestion>
): ReplayResult {
  const result: ReplayResult = {
    ruled: 0,
    matching: 0,
    stillRefused: [],
    wronglyAccepted: [],
    outOfDate: 0,
    waiting: 0,
  };
  for (const d of disputes) {
    const q = questions.get(d.questionId);
    if (
      !q ||
      q.status !== 'approved' ||
      normalize(q.question) !== normalize(d.questionText) ||
      normalize(q.answer) !== normalize(d.correctAnswer)
    ) {
      result.outOfDate++;
      continue;
    }
    const decided = ruling(d);
    if (!decided || !d.submittedAnswer) {
      result.waiting++;
      continue;
    }
    result.ruled++;
    const accepted = accepts(q, d.submittedAnswer);
    const ids = { disputeId: d.id, questionId: q.id };
    if (accepted === (decided === 'accept')) result.matching++;
    else if (accepted) result.wronglyAccepted.push(ids);
    else result.stillRefused.push(ids);
  }
  return result;
}

/**
 * Pairs where one live question accepts a different live question's answer. A person has to look:
 * two answers can differ only in spelling, which is fine.
 */
export function confusedAnswers(
  questions: ReplayQuestion[]
): Array<{ questionId: string; acceptsAnswerOf: string }> {
  const live = questions
    .filter((q) => q.status === 'approved')
    .map((q) => ({
      q,
      forms: new Set([q.answer, ...(q.acceptableAnswers ?? [])].map(normalize)),
    }));
  const pairs: Array<{ questionId: string; acceptsAnswerOf: string }> = [];
  for (const a of live) {
    for (const b of live) {
      if (a === b || Array.from(b.forms).some((form) => a.forms.has(form))) continue;
      if (accepts(a.q, b.q.answer)) pairs.push({ questionId: a.q.id, acceptsAnswerOf: b.q.id });
    }
  }
  return pairs;
}
