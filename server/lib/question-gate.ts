/**
 * The automatic check every new question must pass (STE-349): both Guardians and load:questions.
 *
 * It is the static audit plus two rules learned from live questions. The audit compares words; the
 * first rule here asks the game itself, so it also catches near spellings the game accepts.
 * Messages never quote the answer.
 */
import { asksForSeveralAnswers, questionWordsMarkedCorrect } from './live-library-rules';
import { auditQuestionQuality, type QuestionQualityFinding } from './question-quality-audit';

interface GateQuestion {
  id?: string | null;
  question: string;
  answer: string;
  acceptableAnswers?: string[] | null;
}

export interface GateReport {
  findings: QuestionQualityFinding[];
  flaggedQuestionCount: number;
}

/** A high-severity finding means the question must be rewritten or dropped. */
export function gateQuestions(questions: GateQuestion[]): GateReport {
  const findings = [...auditQuestionQuality(questions).findings];
  questions.forEach((q, i) => {
    const at = {
      questionId: q.id || `index-${i + 1}`,
      questionIndex: i + 1,
      severity: 'high' as const,
    };
    if (questionWordsMarkedCorrect({ ...q, id: at.questionId })) {
      findings.push({
        ...at,
        rule: 'answer_leakage',
        message:
          'The game would mark words copied from the question as correct. Reword the question, or remove the accepted answer that matches it.',
      });
    }
    if (asksForSeveralAnswers(q.question)) {
      findings.push({
        ...at,
        rule: 'multi_answer_mismatch',
        message:
          'The question asks for several answers, but players type one. Ask for one of them.',
      });
    }
  });
  return { findings, flaggedQuestionCount: new Set(findings.map((f) => f.questionId)).size };
}

/** Accepted answers that are safe to add: none lets a player copy words from the question. */
export function safeAcceptedAnswers(question: string, forms: string[]): string[] {
  return forms.filter(
    (form) => !questionWordsMarkedCorrect({ id: '', question, answer: form, acceptableAnswers: [] })
  );
}
