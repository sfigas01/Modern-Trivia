/**
 * Live library rules (STE-349): the static question audit, run on what players see today.
 *
 * Output holds question ids, rule names and counts only. The audit's own messages quote answers,
 * so they never leave this file: the report is uploaded from a public repository.
 */
import { accepts } from './answer-marking-eval';
import {
  auditQuestionQuality,
  type QuestionQualityRule,
  type QuestionQualitySeverity,
} from './question-quality-audit';

export type LiveRule =
  QuestionQualityRule | 'question_words_marked_correct' | 'asks_for_several_answers';

export interface LiveQuestion {
  id: string;
  question: string;
  answer: string;
  acceptableAnswers?: string[] | null;
  [field: string]: unknown;
}

export interface LiveFinding {
  questionId: string;
  severity: QuestionQualitySeverity;
  rule: LiveRule;
}

export interface LiveRulesReport {
  generatedAt: string;
  totalQuestions: number;
  flaggedQuestions: number;
  bySeverity: Record<QuestionQualitySeverity, number>;
  findings: LiveFinding[];
}

/** "Which two…", "what three…", "name four…": the game marks one typed answer. */
const SEVERAL_ANSWERS =
  /\b(?:what|which|name|list|give)(?:\s+(?:are|were|the|other|main))*\s+(?:two|three|four|five|[2-5])\b(?!-)/i;
export function asksForSeveralAnswers(question: string): boolean {
  return SEVERAL_ANSWERS.test(question);
}

const QUESTION_WORD = /[^\s.,;:!?"“”()[\]]+/g;

/** True when a player could copy words from the question and be marked right. */
export function questionWordsMarkedCorrect(question: LiveQuestion): boolean {
  const words = question.question.match(QUESTION_WORD) ?? [];
  // Try runs as long as the longest accepted form, so a full title in the question is caught.
  const longest = Math.max(
    3,
    ...[question.answer, ...(question.acceptableAnswers ?? [])].map((a) => a.split(/\s+/).length)
  );
  for (let start = 0; start < words.length; start++) {
    for (let end = start + 1; end <= Math.min(words.length, start + longest); end++) {
      if (accepts(question, words.slice(start, end).join(' '))) return true;
    }
  }
  return false;
}

export function checkLiveRules(questions: LiveQuestion[], now = new Date()): LiveRulesReport {
  // The audit can report one rule several times for a question; once is enough here.
  const seen = new Set<string>();
  const findings: LiveFinding[] = [];
  const add = (finding: LiveFinding) => {
    const key = `${finding.questionId}|${finding.rule}|${finding.severity}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(finding);
  };
  for (const { questionId, severity, rule } of auditQuestionQuality(questions).findings) {
    // Whether the game really gives the point is checked below, so a shared word alone is a hint.
    add({
      questionId,
      rule,
      severity: rule === 'answer_leakage' && severity === 'high' ? 'medium' : severity,
    });
  }
  for (const q of questions) {
    if (questionWordsMarkedCorrect(q)) {
      add({ questionId: q.id, severity: 'high', rule: 'question_words_marked_correct' });
    }
    if (asksForSeveralAnswers(q.question)) {
      add({ questionId: q.id, severity: 'medium', rule: 'asks_for_several_answers' });
    }
  }
  const order: Record<QuestionQualitySeverity, number> = { high: 0, medium: 1, low: 2 };
  findings.sort(
    (a, b) =>
      order[a.severity] - order[b.severity] ||
      a.rule.localeCompare(b.rule) ||
      a.questionId.localeCompare(b.questionId)
  );
  const bySeverity: Record<QuestionQualitySeverity, number> = { high: 0, medium: 0, low: 0 };
  for (const f of findings) bySeverity[f.severity]++;
  return {
    generatedAt: now.toISOString(),
    totalQuestions: questions.length,
    flaggedQuestions: new Set(findings.map((f) => f.questionId)).size,
    bySeverity,
    findings,
  };
}

export function renderLiveRules(report: LiveRulesReport): string {
  const { high, medium, low } = report.bySeverity;
  const lines = [
    '# Live library rules',
    '',
    `Checked ${report.generatedAt}. No answers in this report.`,
    '',
    `- Live questions: ${report.totalQuestions}`,
    `- Questions with a finding: ${report.flaggedQuestions}`,
    `- Serious: ${high}. Worth a look: ${medium}. Hints: ${low}.`,
    '',
    '| Rule | Severity | Questions |',
    '| --- | --- | ---: |',
  ];
  const counts = new Map<string, number>();
  for (const f of report.findings) {
    const key = `${f.rule} | ${f.severity}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  counts.forEach((count, key) => lines.push(`| ${key} | ${count} |`));
  lines.push('', '## Serious findings', '');
  const serious = report.findings.filter((f) => f.severity === 'high');
  if (serious.length === 0) lines.push('None.');
  for (const f of serious) lines.push(`- ${f.questionId}: ${f.rule}`);
  return `${lines.join('\n')}\n`;
}
