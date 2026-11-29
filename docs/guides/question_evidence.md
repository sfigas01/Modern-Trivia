# Question correctness check (STE-306)

`server/lib/question-evidence.ts` checks a generated trivia question against English Wikipedia before it can go live. It replaces trust in a model's memory with a quote that a computer confirms is in the article.

**Status:** library module with tests. It is not wired into any route or screen yet; STE-308 does that for admin staging.

## How it works

1. A cheap model (`EVIDENCE_QUERY_REQUEST_CONFIG`, gpt-5.4-mini) turns the question into up to 2 Wikipedia searches. The generator's own Wikipedia source link, if any, is looked up first.
2. Up to 3 articles are fetched through a polite client that spaces requests out and retries 429 responses using `Retry-After`. Only the paragraphs related to the question are kept.
3. A stronger model (`EVIDENCE_VERDICT_MODEL`, gpt-6.1-sol, low reasoning) decides **supported**, **contradicted** or **not found**, and must quote one sentence from the passages.
4. **The quote must appear word for word in the fetched text.** If it does not, the verdict cannot pass or reject the question.

## Outcomes

| Decision | When                                                                                     | What should happen                                                           |
| -------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| **pass** | A confirmed quote supports the answer, and the claim is not time-sensitive               | Can go live after the owner's taste review                                   |
| **fail** | A confirmed quote shows the answer or the premise is wrong                               | Drop it (or allow one repair attempt)                                        |
| **hold** | No confirmed proof, a time-sensitive claim, no article found, or the check could not run | Never published automatically. A person checks the source, or it is rejected |

A failed lookup or model call is always a **hold**, never a pass.

### Hold reasons (safe to show without revealing the answer)

| Reason                 | Shown as                                                                      |
| ---------------------- | ----------------------------------------------------------------------------- |
| `no_supporting_quote`  | Wikipedia did not confirm the answer.                                         |
| `quote_not_in_article` | The checker quoted text that is not in the article.                           |
| `time_sensitive`       | The claim can change over time (a record, "current", "first", a recent date). |
| `no_articles_found`    | No matching Wikipedia article was found.                                      |
| `check_failed`         | The check could not run.                                                      |

**Time-sensitive claims** (records, superlatives, "current", "first to", upcoming releases, years within the last two years) are held even when a quote supports them. They caused most wrong answers in the eval, and the content strategy asks for a second source for them. Pass `holdTimeSensitive: false` to turn this off.

## What is stored

The result (`QuestionEvidence`) is meant to be stored with the question in `aiAnalysis.evidence`. No migration is needed.

| Field                                                                                                                 | Reveals the answer?                |
| --------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `decision`, `verdict`, `holdReasons`, `quoteVerified`, `timeSensitive`, `checkedAt`, `models`                         | No                                 |
| `quote`, `sourceUrl`, `articles` (titles often name the answer), `otherAnswers`, `suggestedAcceptedAnswers`, `reason` | **Yes: show only behind a reveal** |

`suggestedAcceptedAnswers` lists alternative spellings the source supports that the question does not accept yet ("Cheops", "Batman TAS"). They are suggestions to add as accepted answers. They do not hold the question.

## Review rules for staging (STE-308)

The owner reviews without seeing answers. The eval showed that a quick read is not a fact check, so the system proves facts and the owner judges fun, wording and fit:

1. **One-click Promote only for `pass`.** The card shows "Verified on Wikipedia: quote confirmed in the article".
2. **`hold` cannot be promoted blind.** The card shows the hold reason in plain words. The owner either reveals the answer and the quote and checks the source, or rejects the question.
3. **"Promote all" promotes only `pass` questions.**
4. **`fail` never reaches the review list.**

## Measured performance

Replaying eval rounds 2 and 3 (59 questions with hand-verified truth labels) through this module's policy:

| Setting                          | Wrong answers passed | Correct answers held or rejected |
| -------------------------------- | -------------------- | -------------------------------- |
| Time-sensitive hold on (default) | **0 of 17**          | 10 of 42 (24%)                   |
| Time-sensitive hold off          | **0 of 17**          | 5 of 42 (12%)                    |

The one correct answer rejected had a real premise error: it called Dartmouth a "town".

**Cost:** about 1 cent per question. **Speed:** about 5–8 seconds per question one at a time. `checkQuestionsEvidence` runs a batch with bounded concurrency (3 by default).

## Limits

- "Verified" means supported by a quoted Wikipedia passage. It is only as current as Wikipedia.
- The checker's queries and verdict come from models. The quote check stops invented evidence, but a passage can still be misread. That is why time-sensitive claims are held.
- The offline eval (`npm run eval:questions -- verify`) uses this same module, so a future eval run measures exactly what production runs.
