import { describe, expect, it } from 'vitest';

import { checkLiveRules, renderLiveRules, type LiveQuestion } from './live-library-rules';

const question = (over: Partial<LiveQuestion> = {}): LiveQuestion => ({
  id: 'one',
  question: 'Which made-up bird has a long neck?',
  answer: 'Tallbird',
  acceptableAnswers: [],
  explanation: 'The Tallbird is made up.',
  category: 'Science',
  difficulty: 'Easy',
  tags: ['Global', 'TimeCapsule', 'Science'],
  sourceUrl: 'https://example.com',
  sourceName: 'Example',
  ...over,
});

const rules = (q: LiveQuestion) =>
  checkLiveRules([q]).findings.map((f) => `${f.severity}:${f.rule}`);

describe('checkLiveRules', () => {
  it('passes a clean question', () => {
    expect(rules(question())).toEqual([]);
  });

  it('flags a question whose own word is marked correct, however short', () => {
    const q = question({
      question: 'What is the symbol for Tin?',
      answer: 'Sn',
      acceptableAnswers: ['Tin'],
    });
    expect(rules(q)).toContain('high:question_words_marked_correct');
  });

  it('flags a question word that is close enough to be marked correct', () => {
    const q = question({
      question: 'What is the opposite of hyperthermia?',
      answer: 'Hypothermia',
    });
    expect(rules(q)).toContain('high:question_words_marked_correct');
  });

  it('flags a long answer written out in full in the question', () => {
    const q = question({
      question: 'Who wrote the novel One Hundred Years of Solitude?',
      answer: 'One Hundred Years of Solitude',
    });
    expect(rules(q)).toContain('high:question_words_marked_correct');
  });

  it('treats a shared word as a hint when the game would not give the point', () => {
    const q = question({
      question: 'Which lake is the largest of the Italian lakes?',
      answer: 'Lake Garda',
    });
    expect(rules(q).filter((r) => r.startsWith('high'))).toEqual([]);
  });

  it('flags a question that asks for several answers', () => {
    const flagged = 'medium:asks_for_several_answers';
    expect(rules(question({ question: 'Which two birds are made up?' }))).toContain(flagged);
    expect(rules(question({ question: 'What are the three made-up birds?' }))).toContain(flagged);
    expect(rules(question({ question: 'Which four-letter bird is made up?' }))).not.toContain(
      flagged
    );
  });

  it('never puts a question or an answer in the report', () => {
    const report = checkLiveRules([
      question({ question: 'Is Tallbird the tall bird?', acceptableAnswers: ['Secretname'] }),
    ]);
    expect(report.findings.length).toBeGreaterThan(0);
    for (const output of [JSON.stringify(report), renderLiveRules(report)]) {
      expect(output).not.toMatch(/tallbird|secretname|tall bird/i);
    }
  });
});
