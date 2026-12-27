import { describe, expect, it } from 'vitest';

import { gateQuestions, safeAcceptedAnswers } from './question-gate';

const question = (over = {}) => ({
  id: 'one',
  category: 'Science & Nature',
  difficulty: 'Easy',
  question: 'Which bird did the Testville museum keep in its lobby?',
  answer: 'Goose',
  acceptableAnswers: ['A goose'],
  explanation: 'It lived there for years.',
  tags: ['Global', 'GlobalEh', 'Science & Nature'],
  sourceUrl: 'https://en.wikipedia.org/wiki/Goose',
  sourceName: 'Wikipedia',
  ...over,
});
const serious = (over = {}) =>
  gateQuestions([question(over)])
    .findings.filter((f) => f.severity === 'high')
    .map((f) => f.rule);

describe('gateQuestions', () => {
  it('passes a sound question', () => {
    expect(serious()).toEqual([]);
  });

  it('stops a near spelling in the question that the game would accept', () => {
    const over = {
      question: 'The Testvile river gave its name to which town with a widget museum?',
      answer: 'Testville',
      acceptableAnswers: [],
    };
    expect(serious(over)).toContain('answer_leakage');
  });

  it('stops an accepted answer too short for the static audit to notice', () => {
    const over = { question: 'What does QZX stand for?', answer: 'Quick zebra crossing' };
    expect(serious({ ...over, acceptableAnswers: [] })).toEqual([]);
    expect(serious({ ...over, acceptableAnswers: ['QZX'] })).toContain('answer_leakage');
  });

  it('stops a question that asks for several answers', () => {
    expect(serious({ question: 'Which two birds lived in the museum lobby?' })).toContain(
      'multi_answer_mismatch'
    );
  });

  it('never quotes the answer in the new messages', () => {
    const { findings } = gateQuestions([
      question({ question: 'What does QZX stand for?', answer: 'QZX', acceptableAnswers: [] }),
    ]);
    const copied = findings.filter((f) => f.message.startsWith('The game would mark'));
    expect(copied).toHaveLength(1);
    expect(copied[0].message).not.toContain('QZX');
  });
});

describe('safeAcceptedAnswers', () => {
  it('leaves out only the forms a player could copy from the question', () => {
    expect(safeAcceptedAnswers('What does QZX stand for?', ['QZX', 'Zebra crossing'])).toEqual([
      'Zebra crossing',
    ]);
  });
});
