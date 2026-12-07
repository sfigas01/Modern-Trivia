import { describe, expect, it } from 'vitest';

import type { Question } from '@shared/models/questions';
import { buildQualityControlPrompt } from './quality-control-prompt';

function makeQuestion(overrides: Partial<Question> & { id: string; question: string }): Question {
  return {
    category: 'General Knowledge',
    difficulty: 'Medium',
    answer: 'Test answer',
    explanation: 'Test explanation.',
    pillar: 'GlobalEh',
    tags: ['Global', 'General Knowledge', 'GlobalEh'],
    acceptableAnswers: [],
    sourceUrl: 'https://example.com/source',
    sourceName: 'Example Source',
    status: 'approved',
    aiAnalysis: null,
    createdAt: new Date('2026-04-25T00:00:00.000Z'),
    updatedAt: new Date('2026-04-25T00:00:00.000Z'),
    ...overrides,
  };
}

describe('buildQualityControlPrompt', () => {
  it('includes the Modern Trivia editorial rubric and review freshness window', () => {
    const prompt = buildQualityControlPrompt(
      [makeQuestion({ id: 'q1', question: 'What is the capital of France?' })],
      new Date('2026-04-25T00:00:00.000Z')
    );

    expect(prompt).toContain('Modern Trivia Quality Control reviewer');
    expect(prompt).toContain('Review date: 2026-04-25');
    expect(prompt).toContain('FreshPrints freshness cutoff: 2026-01-25');
    expect(prompt).toContain('Answer leakage');
    expect(prompt).toContain('GlobalEh');
    expect(prompt).toContain('FreshPrints');
  });

  it('clamps the FreshPrints cutoff to the target month instead of rolling over', () => {
    const mayPrompt = buildQualityControlPrompt(
      [makeQuestion({ id: 'may-end', question: 'What is the capital of France?' })],
      new Date('2026-05-31T00:00:00.000Z')
    );
    const decemberPrompt = buildQualityControlPrompt(
      [makeQuestion({ id: 'december-end', question: 'What is the capital of France?' })],
      new Date('2026-12-31T00:00:00.000Z')
    );

    expect(mayPrompt).toContain('FreshPrints freshness cutoff: 2026-02-28');
    expect(decemberPrompt).toContain('FreshPrints freshness cutoff: 2026-09-30');
  });

  it('serializes the expanded question metadata needed for semantic QA', () => {
    const prompt = buildQualityControlPrompt([
      makeQuestion({
        id: 'metadata-1',
        category: 'Geography',
        difficulty: 'Easy',
        question: 'Which Canadian city hosts the Calgary Stampede?',
        answer: 'Calgary',
        explanation: 'The Calgary Stampede is hosted in Calgary.',
        pillar: 'GreatOutdoors',
        tags: ['CA', 'Geography', 'GreatOutdoors'],
        sourceUrl: 'https://www.thecanadianencyclopedia.ca/en/article/calgary-stampede',
        sourceName: 'The Canadian Encyclopedia',
      }),
    ]);

    expect(prompt).toContain('"category": "Geography"');
    expect(prompt).toContain('"difficulty": "Easy"');
    expect(prompt).toContain('"pillar": "GreatOutdoors"');
    expect(prompt).toContain('"tags"');
    expect(prompt).toContain('"sourceUrl"');
    expect(prompt).toContain('"sourceName"');
  });

  it('covers the five STE-29 known-bad prompt scenarios', () => {
    const prompt = buildQualityControlPrompt(
      [
        makeQuestion({
          id: 'embedded-answer',
          question: 'What city, Calgary, hosts the Calgary Stampede?',
          answer: 'Calgary',
        }),
        makeQuestion({
          id: 'us-centric-globaleh',
          category: 'Geography',
          question: 'What is the capital of Iowa?',
          answer: 'Des Moines',
          pillar: 'GlobalEh',
          tags: ['US', 'Geography', 'GlobalEh'],
        }),
        makeQuestion({
          id: 'wrong-difficulty',
          difficulty: 'Easy',
          question: 'Which enzyme catalyzes the rate-limiting step of glycolysis?',
          answer: 'Phosphofructokinase-1',
        }),
        makeQuestion({
          id: 'typo',
          question: 'Which planett is known as the Red Planet?',
          answer: 'Mars',
        }),
        makeQuestion({
          id: 'stale-freshprints',
          question: 'Which app topped download charts during the 2020 lockdowns?',
          answer: 'Zoom',
          pillar: 'FreshPrints',
          tags: ['Global', 'Technology', 'FreshPrints'],
        }),
      ],
      new Date('2026-04-25T00:00:00.000Z')
    );

    expect(prompt).toContain('embedded-answer');
    expect(prompt).toContain('us-centric-globaleh');
    expect(prompt).toContain('wrong-difficulty');
    expect(prompt).toContain('typo');
    expect(prompt).toContain('stale-freshprints');
    expect(prompt).toContain('answer or a distinctive answer keyword');
    expect(prompt).toContain('not US-centric');
    expect(prompt).toContain('Difficulty');
    expect(prompt).toContain('misspellings');
    expect(prompt).toContain('older than the cutoff');
  });
});

describe('buildQualityControlPrompt — content strategy option (STE-309)', () => {
  const questions = [makeQuestion({ id: 'q1', question: 'What is the capital of France?' })];
  const reviewDate = new Date('2026-04-25T00:00:00.000Z');

  it('is unchanged when the option is off', () => {
    expect(buildQualityControlPrompt(questions, reviewDate, {})).toBe(
      buildQualityControlPrompt(questions, reviewDate)
    );
    expect(buildQualityControlPrompt(questions, reviewDate)).not.toContain('US content test');
  });

  it('uses the v2 audience rules and the 24-month FreshPrints window', () => {
    const prompt = buildQualityControlPrompt(questions, reviewDate, { strategy: true });
    expect(prompt).toContain('FreshPrints freshness cutoff: 2024-04-25');
    expect(prompt).toContain('Apply the US content test');
    expect(prompt).toContain('never fail a question for its pillar alone');
    expect(prompt).toContain('Academic or textbook questions');
    expect(prompt).not.toContain('roughly the last 3 months');
  });
});
