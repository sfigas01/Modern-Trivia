import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  ANSWER_RULES,
  DESIGN_PRINCIPLES,
  PILLAR_JOBS,
  QUESTION_WRITING_RULES,
  THEME_TESTS,
  buildStrategyBlock,
  buildThemeBreakdownPrompt,
  type StrategyRule,
} from './content-strategy-prompt';
import { STRATEGY_PILLAR_TARGETS } from './guardian';

const doc = readFileSync(resolve(__dirname, '../../CONTENT_STRATEGY.md'), 'utf8');

/** The text of the doc from `heading` up to the next heading of the same or a higher level. */
function section(heading: string): string {
  const start = doc.indexOf(`${heading}\n`);
  if (start < 0) throw new Error(`Heading not found in CONTENT_STRATEGY.md: ${heading}`);
  const level = heading.match(/^#+/)![0].length;
  const rest = doc.slice(start + heading.length + 1);
  const next = rest.search(new RegExp(`^#{1,${level}} `, 'm'));
  return next < 0 ? rest : rest.slice(0, next);
}

/** The bold leads of a section's numbered list, in order: "1. **Lead** text" → "Lead". */
function numberedLeads(text: string): string[] {
  return [...text.matchAll(/^\d+\. \*\*(.+?)\*\*/gm)].map((m) => m[1]);
}

const leads = (rules: StrategyRule[]) => rules.map((r) => r.lead);

// If one of these fails, CONTENT_STRATEGY.md and content-strategy-prompt.ts have drifted apart.
// Change both in the same PR (CONTENT_STRATEGY.md section 11).
describe('content strategy doc and generator instructions stay in step', () => {
  it('design principles match section 2', () => {
    expect(leads(DESIGN_PRINCIPLES)).toEqual(numberedLeads(section('## 2. Design principles')));
  });

  it('answer rules match section 5', () => {
    expect(leads(ANSWER_RULES)).toEqual(
      numberedLeads(section('### Answer rules (free-text play)'))
    );
  });

  it('question rules match section 5', () => {
    expect(leads(QUESTION_WRITING_RULES)).toEqual(numberedLeads(section('### Question rules')));
  });

  it('theme tests match section 4', () => {
    const themeSection = section('### What makes a good trivia theme');
    // Only the four tests; the "How generation uses this" steps are a second list.
    expect(leads(THEME_TESTS)).toEqual(numberedLeads(themeSection).slice(0, THEME_TESTS.length));
    expect(themeSection).toContain('**How generation uses this.**');
  });

  it('every pillar has a job, and the pillars match the doc and the quotas', () => {
    const pillars = Object.keys(PILLAR_JOBS).sort();
    expect(pillars).toEqual(Object.keys(STRATEGY_PILLAR_TARGETS).sort());
    for (const pillar of pillars) {
      expect(section('## 4. The four content pillars')).toMatch(
        new RegExp(`^### .*${pillar} \\(`, 'm')
      );
    }
  });
});

describe('buildStrategyBlock', () => {
  it('carries everything section 11 lists, for a theme', () => {
    const block = buildStrategyBlock({ kind: 'theme' });
    expect(block).toContain('Canadian adults aged 18 to 50');
    expect(block).toContain('The US content test');
    expect(block).toContain('1. Correct beats everything.');
    expect(block).toContain('7. Measured, not assumed.');
    expect(block).toContain('There is no pillar or Canadian share to fill');
    expect(block).toContain('12. Records, "firsts" and "current" facts carry a year');
    expect(block).toContain('reversed pairs');
    // v2.3, from eval round 6: no commentary lead-ins, hooks go in the reveal, no paired answers.
    expect(block).toContain('no lead-in or label before a colon');
    expect(block).toContain('4. Hook: say why the fact is interesting, in the explanation.');
    expect(block).toContain('a pair of names');
    expect(block).not.toContain('This batch is for the default game mix');
  });

  it('gives a default-mix batch its pillar job instead of the theme rules', () => {
    const block = buildStrategyBlock({ kind: 'pillar', pillar: 'GreatOutdoors' });
    expect(block).toContain('pillar GreatOutdoors: food, travel and lifestyle');
    expect(block).not.toContain('There is no pillar or Canadian share to fill');
  });
});

describe('buildThemeBreakdownPrompt', () => {
  it('asks for fan-facing subtopics with hooks and lists earlier questions', () => {
    const prompt = buildThemeBreakdownPrompt('Dinosaurs', 3, ['Which dinosaur …?']);
    expect(prompt).toContain('exactly 3 DISTINCT, fan-friendly subtopics');
    expect(prompt).toContain('"hook"');
    expect(prompt).toContain('1. Which dinosaur …?');
    expect(prompt).not.toContain('Every subtopic must fit this pillar');
    expect(prompt).toContain('never as words in the question');
  });
});
