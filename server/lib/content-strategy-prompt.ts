/**
 * Content strategy v2.3 as generator instructions (STE-309, CONTENT_STRATEGY.md section 11).
 *
 * CONTENT_STRATEGY.md is the owner-approved source. This module carries the parts the generator
 * must follow: the audience and US content test (section 1), the design principles (section 2),
 * each pillar's job and the theme rules (section 4), and the writing rules and duplicate
 * definition (section 5). Rules keep the doc's numbering and bold lead, and
 * content-strategy-prompt.test.ts fails when the doc and this module drift apart.
 *
 * When a section changes, change this module in the same PR and check it with an eval round.
 */
import type { StrategyPillar } from './guardian';

export const CONTENT_STRATEGY_VERSION = 'strategy-v2.3' as const;

/** One numbered rule. `lead` is the rule's bold lead in CONTENT_STRATEGY.md, word for word. */
export interface StrategyRule {
  lead: string;
  text: string;
}

// --- Section 1 ---

export const AUDIENCE_BLOCK = `Audience (content strategy section 1):
- Players are Canadian adults aged 18 to 50 in a mixed group (friends, family or co-workers of different ages) playing as teams in one room. Global and American pop culture is most of what they know and enjoy.
- Canadian content is a flavour, not the default. Never force Canada into a question that does not need it.
- The US content test: would someone who grew up in Canada, or anywhere else, know this? IN: US film, TV, music, celebrities, sports stars, brands, internet culture, US events that mattered worldwide (the Moon landing) and US places famous worldwide (Hollywood, the Grand Canyon). OUT: US history beyond world-famous moments, US geography (states, capitals, rivers), US politics, government and civics, and anything taught mainly in US schools.
- A good question makes the room lean in: someone half-knows it, a teammate argues, they reason from the clue, and the reveal gets a "huh!" even from players who got it wrong.`;

// --- Section 2 ---

export const DESIGN_PRINCIPLES: StrategyRule[] = [
  {
    lead: 'Correct beats everything.',
    text: 'One answer that can be defended, backed by a quotable source. Never write a question you could not defend at the reveal.',
  },
  {
    lead: 'Knowable, not obscure.',
    text: 'Difficulty comes from facts people half-know, not from facts nobody knows. A question nobody gets is broken, not hard.',
  },
  {
    lead: 'Workable.',
    text: 'At Medium and Hard, include at least one hint that lets a player who does not know the fact reason toward the answer.',
  },
  {
    lead: 'Not giveaway.',
    text: 'The hint helps reasoning but must not hand over the answer. Someone who knows nothing about the topic must not get it from the words alone.',
  },
  {
    lead: 'Interesting.',
    text: 'Every question has a hook: a surprise, a story, a link between two things, or a bit of national pride. The explanation is part of the question.',
  },
  {
    lead: 'Everyone gets their moment.',
    text: 'Across a batch, give every age group and kind of player something they own.',
  },
  {
    lead: 'Measured, not assumed.',
    text: 'A difficulty label is a guess. Label honestly; when unsure, label one level harder.',
  },
];

// --- Section 3 (difficulty targets, needed to label honestly) ---

export const DIFFICULTY_BLOCK = `Difficulty is a target correct rate for this audience: Easy 75-95% of the room gets it, Medium 45-75%, Hard 20-45% (reachable with real knowledge or a good clue).`;

// --- Section 4 ---

export const PILLAR_JOBS: Record<StrategyPillar, string> = {
  TimeCapsule:
    'TimeCapsule: shared memories. Nostalgia from the 80s, 90s and 2000s that crosses generations: things still referenced, rerun, sampled or memed. Not plot details only a fan at the time would know. If someone under 30 would not have lived through it, include a hint they can still use.',
  GlobalEh:
    "GlobalEh: the smart pillar. General knowledge from a world view: world capitals and landmarks, science and nature, history and culture outside the US, Nobel Prizes, the World Cup and the Olympics, and Canada's place in the world. Nothing that fails the US content test. Give textbook facts (bare capital-city recall) a hook or a clue, or leave them out.",
  FreshPrints:
    'FreshPrints: recent culture. Music, film, TV, internet culture, sport and news from the last 12-24 months that crossed into the mainstream (a chart-topper, not a niche TikTok sound). No scandal, gossip or questions that mock private people.',
  GreatOutdoors:
    'GreatOutdoors: food, travel and lifestyle. Dishes and drinks from around the world, famous road trips and landmarks, the outdoors and everyday life. Canada first but not Canada only; Canadian questions cover every region, not just Toronto. Clue in regional facts so others can work them out. Only widely known slang.',
};

/** The four tests of a good trivia theme, numbered as in section 4. */
export const THEME_TESTS: StrategyRule[] = [
  {
    lead: 'Deep enough:',
    text: 'at least 15 facts a mixed room half-knows.',
  },
  {
    lead: 'Fan-facing, not academic:',
    text: 'about moments, people, places, quotes and stories, not classifications, mechanisms or exact dates.',
  },
  {
    lead: 'Shared:',
    text: 'people of several ages and backgrounds have a way in, and it passes the US content test.',
  },
  {
    lead: 'Bounded where that helps:',
    text: 'an era, a region or a format makes a broad topic plannable.',
  },
];

// --- Section 5 ---

export const ANSWER_RULES: StrategyRule[] = [
  {
    lead: 'One answer that is short to name:',
    text: 'a person, place, thing, title, word or a year/number with no rounding. Players type it; never a sentence, a list or a pair of names (two skaters, a duo): ask for one of them.',
  },
  { lead: 'No approximations:', text: 'no "roughly how fast" or "about how many".' },
  {
    lead: 'No contested facts:',
    text: 'no disputed "firsts", no "largest" when the measure is unclear, and no counts that change over time unless the question states the date.',
  },
  {
    lead: 'List accepted alternatives',
    text: '(acceptableAnswers) whenever a fair player could type something else: surnames, common short forms, translations.',
  },
  {
    lead: 'No trick or "not a…" answers',
    text: 'unless the question openly sets up a trick.',
  },
  {
    lead: 'Reword rather than widen.',
    text: 'If a question needs several different accepted answers to be fair, rewrite it so it has one.',
  },
  {
    lead: 'The answer is not in the question,',
    text: 'including a nickname or an accepted answer.',
  },
];

export const QUESTION_WRITING_RULES: StrategyRule[] = [
  {
    lead: 'Clear premise:',
    text: 'the premise must be true, and the answer must be the kind of thing the question asks for.',
  },
  {
    lead: 'Hint path at Medium and Hard:',
    text: 'include at least one hint a reasonable player can use: an era, a place, a link, or a play on a name.',
  },
  {
    lead: 'Not giveaway:',
    text: 'someone who knows nothing about the topic must not be able to work the answer out from the words alone.',
  },
  {
    lead: 'Hook:',
    text: 'say why the fact is interesting, in the explanation. The question carries the clue, not commentary about the fact.',
  },
  {
    lead: 'Length:',
    text: 'usually 12-30 words. Short enough to read aloud in one breath, long enough to carry a hint.',
  },
  {
    lead: 'Neutral wording:',
    text: 'no "best" or "greatest" opinions; gender-neutral and inclusive; never punch down.',
  },
  {
    lead: 'Canadian spelling and units first:',
    text: 'colour, centre, metric. Imperial units in brackets if helpful.',
  },
  {
    lead: 'Lead with a clue players can reason from,',
    text: 'then ask, in plain sentences a host can read aloud. The clue is a fact (an era, a place, a character), not a remark: no lead-in or label before a colon ("A gentle throwback:", "Everyone knows...") and no list of clues followed by a colon. Keep the common wrong guess possible.',
  },
  {
    lead: 'Pin down the one answer with a real detail:',
    text: 'the character, role, year or the first time something happened. "Which Canadian actor plays Ricky on Trailer Park Boys?", not "Which Canadian actor is known for Trailer Park Boys?"',
  },
  {
    lead: 'No vague asks',
    text: 'such as "What did this show famously tackle?" or "What connection does this symbol represent?"',
  },
  {
    lead: 'No textbook questions:',
    text: 'no classifications ("What type of dinosaur was Triceratops?") and no exact dates unless the date itself is famous ("In what year did the Berlin Wall fall?" is fine).',
  },
  {
    lead: 'Records, "firsts" and "current" facts carry a year',
    text: '("In 2024, who…"). Say "first" only for a real first.',
  },
];

export const DUPLICATE_RULE = `Duplicates: two questions are duplicates when knowing one answer gives away the other, in either direction, including rewordings and reversed pairs ("Who holds the record for the most Olympic gold medals?" duplicates "Michael Phelps holds what Olympic record?"). No question in the batch may duplicate another, or an existing question listed below.`;

export const EXPLANATION_RULE = `Explanation (the reveal): 1-3 sentences. Confirm the answer, then give one extra "huh!" fact that makes even a wrong answer worth hearing. No claim the source does not support.`;

function numbered(title: string, rules: StrategyRule[]): string {
  return `${title}\n${rules.map((r, i) => `${i + 1}. ${r.lead} ${r.text}`).join('\n')}`;
}

/** What a generation call is for: one pillar of the default mix, or a player- or owner-chosen theme. */
export type StrategyScope = { kind: 'pillar'; pillar: StrategyPillar } | { kind: 'theme' };

function scopeBlock(scope: StrategyScope): string {
  if (scope.kind === 'pillar') {
    return `This batch is for the default game mix, pillar ${PILLAR_JOBS[scope.pillar]}`;
  }
  return `This batch is for a chosen theme. The theme decides what the questions are about: stay on the theme itself, not a loosely related subject. There is no pillar or Canadian share to fill. After writing each question, set its "pillar" to the one it fits best: TimeCapsule (80s-2000s nostalgia), GlobalEh (world general knowledge), FreshPrints (last 12-24 months) or GreatOutdoors (food, travel, lifestyle).`;
}

/**
 * The strategy instructions appended to Guardian's generation and repair prompts.
 * Content strategy section 11 lists what they must carry.
 */
export function buildStrategyBlock(scope: StrategyScope): string {
  return [
    `Modern Trivia content strategy (${CONTENT_STRATEGY_VERSION}). Follow all of it.`,
    AUDIENCE_BLOCK,
    numbered(
      'Design principles, in rank order (when two conflict, the higher one wins):',
      DESIGN_PRINCIPLES
    ),
    DIFFICULTY_BLOCK,
    scopeBlock(scope),
    numbered('Answer rules (players type the answer; fuzzy matching marks it):', ANSWER_RULES),
    numbered('Question rules:', QUESTION_WRITING_RULES),
    DUPLICATE_RULE,
    EXPLANATION_RULE,
  ].join('\n\n');
}

/** Instructions for the theme breakdown step (section 4, "Break down"). */
export function buildThemeBreakdownPrompt(
  theme: string,
  count: number,
  existingQuestions: string[],
  /** Default-mix generation: the pillar's job (section 4), so subtopics fit the pillar. */
  pillarJob?: string
): string {
  const existing =
    existingQuestions.length > 0
      ? existingQuestions.map((q, i) => `${i + 1}. ${q}`).join('\n')
      : '(none yet)';
  return `Plan a trivia batch for the theme "${theme}".

${AUDIENCE_BLOCK}

${numbered('A good trivia theme is:', THEME_TESTS)}
${pillarJob ? `\nEvery subtopic must fit this pillar. ${pillarJob}\n` : ''}
Break the theme into exactly ${count} DISTINCT, fan-friendly subtopics: moments, people, places, quotes, songs, characters or stories a mixed room half-knows. Each subtopic gets a hook: one line on why a room would enjoy it. The hook is used in the explanation (the reveal), never as words in the question. Avoid classifications, mechanisms, exact dates and textbook detail. Spread the subtopics across the whole theme so they don't all lead to the same answer, and so different ages each get something.

Questions already written for this theme (plan different subtopics with different answers):
${existing}

Return only valid JSON:
{ "subtopics": [ { "subtopic": "string", "hook": "string" } ] }`;
}

/** A pillar-generation prompt can only name a real pillar; anything else falls back to theme mode. */
export function isStrategyPillar(value: string): value is StrategyPillar {
  return Object.prototype.hasOwnProperty.call(PILLAR_JOBS, value);
}
