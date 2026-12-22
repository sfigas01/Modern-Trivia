import type { Question } from '@shared/models/questions';

type QualityControlQuestionPayload = Pick<
  Question,
  | 'id'
  | 'category'
  | 'difficulty'
  | 'question'
  | 'answer'
  | 'explanation'
  | 'pillar'
  | 'tags'
  | 'sourceUrl'
  | 'sourceName'
>;

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function monthsBefore(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const targetMonth = date.getUTCMonth() - months;
  const targetMonthLastDay = new Date(Date.UTC(year, targetMonth + 1, 0)).getUTCDate();
  const targetDay = Math.min(date.getUTCDate(), targetMonthLastDay);

  return new Date(Date.UTC(year, targetMonth, targetDay));
}

function toQualityControlPayload(question: Question): QualityControlQuestionPayload {
  return {
    id: question.id,
    category: question.category,
    difficulty: question.difficulty,
    question: question.question,
    answer: question.answer,
    explanation: question.explanation,
    pillar: question.pillar,
    tags: question.tags ?? [],
    sourceUrl: question.sourceUrl ?? null,
    sourceName: question.sourceName ?? null,
  };
}

/** Optional review settings. Omitted, the prompt is unchanged. */
export interface QualityControlOptions {
  /**
   * Content strategy v2.2+ (STE-309): the audience and US content test replace the GlobalEh
   * line, FreshPrints uses the 12-24 month window, and theme questions are judged on the theme.
   * Off by default until eval round 6 shows the strategy prompts work.
   */
  strategy?: boolean;
}

// v2 pillar rules (CONTENT_STRATEGY.md sections 1 and 4) used when `strategy` is on.
const STRATEGY_PILLAR_RULES = (
  cutoff: string
) => `- Audience: Canadian adults aged 18-50 in mixed groups, who know global and American pop culture well. Apply the US content test: US film, TV, music, celebrities, brands, internet culture and world-famous US events and places are fine; US school or civic knowledge (US history beyond world-famous moments, US geography, US politics and government) fails. A question never needs a Canadian angle; flag one that forces Canada in.
- GlobalEh: general knowledge from a world view. Flag bare textbook recall with no hook or clue.
- FreshPrints: recent mainstream culture from roughly the last 24 months (on or after ${cutoff}). Flag older items.
- Pillar tags: questions written for a chosen theme carry the pillar they fit best. Flag only a pillar tag that clearly does not fit; never fail a question for its pillar alone.
- Academic or textbook questions (classifications, mechanisms, exact dates that are not famous) and vague asks ("what did X famously tackle?") are editorial concerns: flag them.`;

export function buildQualityControlPrompt(
  questions: Question[],
  reviewDate = new Date(),
  options: QualityControlOptions = {}
): string {
  const staleFreshPrintsCutoff = monthsBefore(reviewDate, options.strategy ? 24 : 3);
  const pillarRules = options.strategy
    ? STRATEGY_PILLAR_RULES(formatDate(staleFreshPrintsCutoff))
    : `- GlobalEh: this pillar must be globally relevant and not US-centric unless the US topic has clear worldwide significance.
- FreshPrints: this pillar should reflect recent culture, news, or trends from roughly the last 3 months. Flag stale items older than the cutoff.`;

  return `You are the Modern Trivia Quality Control reviewer. Review each trivia item against factual accuracy and the game's editorial standards.

Review date: ${formatDate(reviewDate)}
FreshPrints freshness cutoff: ${formatDate(staleFreshPrintsCutoff)}

For each question return one of:
- "pass"  — question, answer, explanation, tags, pillar, and difficulty are suitable
- "flag"  — likely usable, but has an editorial concern, minor typo, weak source, stale clue, possible tag issue, or uncertain fact
- "fail"  — factually wrong, misleading, answer leaks into the prompt, circular wording, clearly wrong tag/pillar/difficulty, or unusable as trivia

Evaluate these Modern Trivia quality rules:
- Factual correctness: question, answer, and explanation must agree and be verifiable.
- Question–answer coherence (premise + answer type): the question's premise must hold, and the answer must be a direct answer of the type the question asks for — asks for a band → the answer names a band; asks for a year → the answer is a year; asks for a person → the answer names a person. A negation or trick answer ("not a…", "none", "no such…", "it wasn't…") FAILS coherence unless the question is explicitly framed to invite it (e.g. "Which of these is NOT…"). Example failure: "Which Canadian band released 'Immigrant Song'?" → "Not a Canadian band (Led Zeppelin)" — the fact is right but the premise (that a Canadian band released it) is false, so the pair is unplayable. When coherence fails but the stated fact is defensible, the fix is to rewrite the QUESTION to fit the answer (keep the fact, drop the false premise), e.g. "Which band is known for 'Immigrant Song'?" → "Led Zeppelin".
- Obviousness (could an average player with NO knowledge of this topic derive the answer from the question text alone?): FAIL "obviousness" when either is true —
  - Self-answering: the answer is embedded in or trivially implied by a famous compound name, title, or phrase used in the question. Example: "Which team is known as the Maple Leafs?" → "Toronto" — the nickname alone hands over the city; no hockey knowledge required.
  - Trivially binary/constrained: the question's own framing leaves only one plausible option (e.g. an absurd or impossible alternative), so guessing correctly requires no real recall.
  This is different from answer leakage (the exact answer string appearing in the question) — obviousness catches answers that are *derivable*, not just *repeated*.
- Difficulty calibration: does the stated difficulty ("Easy" | "Medium" | "Hard") actually match how hard the question is for a general adult player? FAIL "obviousness" (difficulty is part of the same signal) when the label is miscalibrated — a giveaway fact labelled Hard or Medium, or a genuinely specialist/obscure fact labelled Easy. Editorial target: interesting but knowable — Hard should still be answerable by someone with real trivia knowledge, not obscure for its own sake (obscurity-by-request is out of scope here; this only flags mislabelling of ordinary rounds).
- Answer leakage: the answer or a distinctive answer keyword must not appear in the question text.
- Circular wording: do not ask who/what something is while naming the answer in the question.
- Clarity and typos: flag misspellings, awkward wording, unclear references, and prompts without one best answer.
- Category and tags: tags should include a correct region tag (CA, US, or Global), category tag, and pillar tag.
${pillarRules}
- Sources: use sourceUrl/sourceName when present; flag missing, vague, or irrelevant sources if they weaken verification.

When "coherence" is "fail", set "verdict" to "fail" as well, and — if the stated fact is defensible — put the rewritten question in "suggestedQuestion" (a question that fits the given answer with the false premise removed). When "obviousness" is "fail" because the question is self-answering or trivially constrained, also set "verdict" to "fail" and put a harder rewrite that tests real knowledge of the topic (or, if no faithful harder version exists, a full replacement question on the same topic/answer) in "suggestedQuestion". When "obviousness" is "fail" only because of a difficulty mislabel, set "verdict" to "fail" and put the correct level in "suggestedDifficulty"; leave "suggestedQuestion" empty unless the question text itself also needs to change. Leave "suggestedQuestion" and "suggestedDifficulty" as empty strings whenever they don't apply.

Return valid JSON:
{
  "results": [
    {
      "id": "<question id>",
      "verdict": "pass" | "flag" | "fail",
      "coherence": "pass" | "fail",
      "obviousness": "pass" | "fail",
      "confidence": 0-100,
      "reason": "one sentence naming the main factual or editorial reason",
      "suggestedQuestion": "<rewritten question when coherence or obviousness fails and a faithful rewrite exists, else empty string>",
      "suggestedDifficulty": "<Easy|Medium|Hard when obviousness fails due to a difficulty mislabel, else empty string>"
    }
  ]
}

Questions to review:
${JSON.stringify(questions.map(toQualityControlPayload), null, 2)}`;
}
