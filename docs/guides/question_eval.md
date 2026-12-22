# Offline question eval (STE-304)

A small, offline experiment that compares question generators against the owner's blind ratings, and checks whether an LLM judge can stand in for those ratings during development.

It exists to answer one question before more is added to the themed-generation pipeline (STE-167 / STE-303): **which parts of the pipeline actually improve the questions players see?**

The eval runs **offline**. It uses no database, Railway, scheduler or feature flag, and it changes no production code path. It only calls existing generation and QA functions.

## What it compares

| Group                                | What it is                                                                                                                                           | Why it's included                                                  |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| **A: Guardian as is**                | `generateQuestions()`, the existing staging generator: coverage plan → one generation call → static audit → LLM fact check → one repair pass         | The simple baseline that already exists                            |
| **B: Guardian + Wikipedia passages** | Wikipedia search → 3 articles → one generation call using only those articles → the same static audit and LLM fact check, with hard failures dropped | Tests E1's core idea (source grounding) without its infrastructure |
| **Library anchors**                  | 8 approved questions from `server/seed-data.json`                                                                                                    | Shows the bar the current library sets                             |
| **Planted bad**                      | 8 known-bad questions from `test/fixtures/benchmark/cases.json`                                                                                      | Checks that both the owner and the judge catch obvious defects     |

Six themes are covered: 2 standard, 2 Canadian, 1 niche and 1 Fresh Prints. Each arm generates 4 questions per theme. The themes and anchors live in `test/fixtures/question-eval/config.json`.

### Known differences between the arms

These are deliberate, and should be kept in mind when reading results:

- Arm A has a repair pass and arm B does not, so A's yield is helped by repair.
- Arm A plans subtopics before generating; arm B gets its variety from the articles.
- Arm B uses a direct MediaWiki fetch, not the theme pipeline's retrieval stack (which pins IP addresses and needs registry hashes). It approximates E1's grounding, not its exact retrieval.
- Arm A's internal drops are not visible, so "dropped by QA gate" is reported for arm B only.

## How to run

```sh
npm run eval:questions -- generate --dry-run        # plan and spend cap; no calls
npm run eval:questions -- generate                  # every arm + blind review sheet (cap $3)
npm run eval:questions -- generate --retry-failed   # rerun only arm/theme pairs that failed
npm run eval:questions -- judge [--rubric v2]       # LLM judge on the same sheet (cap $2)
npm run eval:questions -- verify                    # the app correctness check on every item (cap $2; docs/guides/question_evidence.md)
npm run eval:questions -- repeats                   # repeats across simulated games (cap $1)
npm run eval:questions -- rating-page --title "…"   # owner rating page HTML for the run
npm run eval:questions -- import-ratings --from <dir>  # rating page export -> ratings.csv
npm run eval:questions -- score                     # ratings (+ judges, facts) -> report
```

Every command takes `--config <file>` (default `test/fixtures/question-eval/config.json`, round 1; round 2 is `round-2.json`) and `--run reports/question-eval/<runId>` (default: the latest run). `--max-usd <n>` changes a spend cap and `--model <id>` changes the judge or verifier model.

**Key:** set `AI_INTEGRATIONS_OPENAI_API_KEY` to a **separately capped** OpenAI project key. Do not use the production key or the E1 preview key.
In a Claude Code cloud session where the key is saved as a network secret, set the variable to any placeholder and add `NODE_USE_ENV_PROXY=1`:

```sh
AI_INTEGRATIONS_OPENAI_API_KEY=proxy-injected NODE_USE_ENV_PROXY=1 npm run eval:questions -- generate
```

**Spend:** every OpenAI call, including Guardian's internal ones, is counted. No new request is sent once the cap is reached. Costs are upper bounds from the price table in `server/lib/question-eval.ts`; recheck it against current OpenAI pricing. Expect well under $1 per full run.

## Output

Everything goes to `reports/question-eval/<runId>/` (gitignored, files are mode 0600):

| File                        | Contents                                                       | Contains answers?                                          |
| --------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------- |
| `candidates.json`           | Every question, its group, Guardian's verdict, cost and timing | Yes                                                        |
| `key.json`                  | Blind item ID → group                                          | No, but it unblinds the sheet: don't open it before rating |
| `review-sheet.csv`          | The blind sheet to rate                                        | Yes                                                        |
| `judge.json`                | Judge ratings and cost                                         | Yes, in the reasons                                        |
| `judge-v2.json`             | Judge ratings with the round 1 owner calibration               | Yes, in the reasons                                        |
| `verify.json`               | Evidence check: verdict, quote, source and gate decision       | Yes                                                        |
| `facts.csv`                 | Hand-verified truth labels: `item,truth,note`                  | Yes, in the notes                                          |
| `rating-page.html`          | The owner rating page for this run                             | Yes                                                        |
| `report.md` / `report.json` | Results                                                        | Judge reasons may mention answers                          |

**Do not commit these files or paste them into Linear, GitHub or chat.** The owner is also a player, so rating a sheet spoils those questions for the owner.

## Rating the sheet

**Rating page (preferred).** `rating-page` writes `rating-page.html` from the committed template `script/question-eval-rating-page.html`. Publish it as a private artifact whose database allows owner-only reads and writes (`db` rules `[{path: "", read: "owner", write: "owner"}]`). Ratings save to `ratings/<item>` as the owner goes. Export that collection to a folder of JSON files and run `import-ratings --from <folder>`.

**Spreadsheet (alternative).**

1. Copy `review-sheet.csv` to `ratings.csv` in the same folder.
2. Open it in Google Sheets or Excel. Fill in the seven rating columns using [trivia_quality_rubric.md](trivia_quality_rubric.md).
3. Export it back to CSV and run `score`.

| Column       | Values                                               |
| ------------ | ---------------------------------------------------- |
| `correct`    | `y` / `n` / `u` (unsure)                             |
| `one_answer` | `y` / `n`                                            |
| `fun`        | `1`–`5`                                              |
| `difficulty` | `E` / `M` / `H` (how hard it really is)              |
| `fits`       | `y` / `n`                                            |
| `verdict`    | `keep` / `fix` / `drop`                              |
| `why`        | one short line (optional, but the most useful input) |

Leave a whole row blank to skip it; it is reported as unrated. Invalid cells are reported, never guessed. Rate the questions in sheet order and don't open `key.json` until scoring is done.

## Round 1 decision rules (fixed before any results)

Round 1 compared A with B (Wikipedia grounding). Its outcome is recorded in STE-304.

These rules were written before the first run so the results can't be read to fit a preferred answer. The thresholds are judgement calls, and they are stated as such. With about 20–25 rated items per arm, only large differences are meaningful, so check the confidence intervals in the report.

1. **Grounding (B vs A).** Grounding earns its place if arm B's keep rate is at least **15 points** higher than A's, **or** its factual-error rate is at least **10 points** lower, **and** its mean fun score is no more than **0.5** lower.
   - If neither holds, prefer A: it is simpler and already exists.
   - If B wins only on the niche or Fresh Prints themes, use grounding only for those kinds of theme.
2. **Accuracy vs fun.** If B is more accurate but at least 0.5 less fun, the next experiment should improve B's prompt. Adding verification stages is not the answer to that problem.
3. **Guardian's own fact check.** If the owner marks **2 or more** questions incorrect that Guardian's fact check had passed, the factual gate is the weak point. Test a stronger fact check before adding new stages.
4. **The judge.** The judge can stand in for owner ratings during development if it agrees with the owner's keep-vs-reject decision on at least **80%** of items, with Cohen's kappa of at least **0.6**, **and** it rejects at least **7 of 8** planted bad questions.
   - Otherwise, owner ratings stay in the loop. Use the disagreements to revise the judge prompt and rerun `judge` on the same sheet, which is cheap.
5. **E1's extra stages** (separate fact review, evidence review, quality review, repair). Each is justified only if the failure it targets shows up in at least **10%** of the rated A/B questions.
6. **The library bar.** If A's keep rate is at or above the library anchors' keep rate, A already matches the current library's quality.

Record the outcome of each rule in STE-304 when the run is complete.

## Round 2: style guide, correctness check and taste check

Round 1 found that most bad questions were playability problems (ambiguity, wrong difficulty labels, explanation-style answers, too academic), and that Guardian's model-memory fact check passed both confirmed wrong answers. Round 2 (`--config test/fixtures/question-eval/round-2.json`) tests three candidate fixes on the same six themes, with 3 questions per theme per arm:

| Piece                              | What it is                                                                                                                                                                    | Question it answers                             |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| **A2**                             | Guardian with `WRITER_STYLE_GUIDE_V2` (`server/lib/trivia-style-guide.ts`), written from the owner's round 1 notes                                                            | Do prompt rules fix the playability problems?   |
| **Evidence check** (`verify`)      | A cheap model picks Wikipedia searches; the script fetches the articles and keeps related passages; a strong model gives a verdict that must quote the passages word for word | Can an always-on check catch wrong answers?     |
| **Judge v2** (`judge --rubric v2`) | The round 1 judge plus `JUDGE_CALIBRATION_V2`, written from where it disagreed with the owner                                                                                 | Can an automated check apply the owner's taste? |

Three planted questions with known false answers are included to test the correctness checks.

**Truth labels.** Correctness is not measured from owner ratings, since a quick read is not a fact check. Every item gets a hand-verified label in `facts.csv` (`correct`, `incorrect` or `unverifiable`), checked against Wikipedia or another reliable source. Labels are written **before** reading `verify.json`, so the evidence check's verdicts cannot anchor them. Planted questions are labelled `incorrect`.

Order of steps: `generate` → owner rates (blind) → write `facts.csv` → `verify` → `judge` (v1 and v2) → `score`.

### Round 2 decision rules (fixed before any results)

1. **Style guide (A2 vs A).** A2 replaces the default prompt if its owner keep rate is at least **15 points** higher than A's, **or** its ambiguity rate is at most half of A's with no explanation-style answers, provided its mean fun is no more than **0.3** lower and it has no more wrong answers (by truth label) than A. Otherwise, revise the guide from the new notes and rerun.
2. **Difficulty labels.** If A2's labels match the owner's rating for at least **60%** of questions (round 1: 38%), prompt calibration is enough. If not, difficulty needs another mechanism, such as the judge's estimate or real player correct rates.
3. **Correctness check.** The evidence check becomes the always-on correctness gate if it passes **zero** wrong answers (truth `incorrect`, planted ones included) and holds or rejects at most **25%** of correct ones. If it passes any wrong answer, find out why before adopting it. Compare it with Guardian's fact check on the same items.
4. **Taste check (judge v2).** Judge v2 can act as an automated content-strategy filter that sends questions for review (not one that makes final decisions) if it matches the owner's keep-vs-reject decision on at least **75%** of items with kappa of at least **0.4**. Otherwise the owner, or real player signals, stay the taste check.
5. **Cost.** Report the cost per kept question with the evidence check included. The gate must not raise it by more than **3x** for an on-demand round to stay cheap.

Record the outcome of each rule in STE-304.

## Round 3: theme handling and repeats

Round 2 showed that the theme drives quality. Narrow themes (a local scene, hyper-local slang) produced unverifiable, hard and repeated questions, and academic themes drifted into textbook questions. Both generators also converged on the same obvious facts, which would repeat across games. Round 3 (`--config test/fixtures/question-eval/round-3.json`) uses eight themes chosen with the owner to resemble real player requests: 90s cartoons, Hockey, Harry Potter, Taylor Swift, Space, Food around the world, Movies of 2026, and Canadian road trip.

| Arm   | What it is                                                                                                                                                                                                                                                              |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A** | Guardian as is, with no history.                                                                                                                                                                                                                                        |
| **T** | A theme brief first (breadth, academic risk, a widened theme only when the theme is narrow, and 6–10 well-known subtopics), then Guardian with the brief and the theme's earlier questions as history, then a filter that drops any question reusing an earlier answer. |

Each arm generates **3 simulated games** per theme, with 2 questions per game. Only **game 1** goes on the owner's sheet (32 questions, plus 3 planted false questions). `repeats` asks the strong model which game 2 and game 3 questions repeat a fact from an earlier game of the same arm and theme. The evidence check (round 2's correctness gate) and **judge v3** (round 2 calibration plus the owner's US content test, `JUDGE_CALIBRATION_V3`) run on the rated items. Truth labels are written before reading `verify.json`, as in round 2.

The owner rates **fit** under the new audience rule (US pop culture fits; US school knowledge does not). The rating page also says that two sources may write the same fact and to rate each on its own merits, since repeats are measured separately.

Order: `generate` → owner rates → `facts.csv` → `verify` → `repeats` → `judge --rubric v3` (and v2 for comparison) → `score`.

### Round 3 decision rules (fixed before any results)

1. **Theme brief.** T replaces A as the generation path if its owner keep rate is at least **10 points** higher than A's, and it has no more wrong or unverifiable answers (by truth label) than A. If T wins only on the narrow or academic themes (Harry Potter, Taylor Swift, Space), use the brief only when it rates a theme narrow or academic.
2. **Repeats.** The history-plus-same-answer filter is adopted if T's repeat rate in games 2 and 3 is at most **half** of A's, and at most **15%** of later-game questions.
3. **Audience rule.** Under the new fit rule, T's off-brand rate is at most **20%**.
4. **Taste check (judge v3).** Judge v3 becomes the automated taste filter (sending questions for review, never making final decisions) if it matches the owner's keep-vs-reject decision on at least **75%** of items with kappa of at least **0.4**: the same bar as round 2. If it misses again, test jev (TypeSafe AI) as the taste check before trying a judge v4.
5. **Correctness check (confirmation).** The evidence check passes **zero** wrong answers again. If it passes any, the gate goes back to review before it ships.

Record the outcome of each rule in STE-304.

## Round 4: today's date and theme history (STE-305)

STE-305 gave Guardian today's date, plus rules to write past events in the past tense, keep a theme inside its time window, and use only still-current records and "firsts". Round 4 (`--config test/fixtures/question-eval/round-4.json`) reruns round 3's eight themes with 3 simulated games and 2 questions per game. There is no theme brief.

| Arm   | What it is                                                                                                                             |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **A** | Guardian with today's date and no history.                                                                                             |
| **H** | Guardian with today's date and this arm's earlier games for the theme as `existingExamples`, as the staging route passes DB questions. |

Order: `generate` → `repeats`. An agent hand-reads every generated question from all 3 games for date errors and reports only the counts, never the questions or answers. Owner rating is optional.

### Round 4 decision rules (fixed before any results)

1. **Date.** No generated question, in either arm or any game, may describe an event before the run date as upcoming or scheduled. No "Movies of 2026" question may fall outside 2026.
2. **Repeats.** H's repeat rate in games 2 and 3 is no higher than round 3's history arm (0%) plus noise: at most **10%**. It must also be no higher than A's.

Record the outcome of each rule in STE-305.

## Round 5: batch size

Staging asks Guardian for 15 questions in one call. Rounds 1–4 asked for 2 per call. Guardian plans one distinct subtopic and angle per question before writing, so a 15-question call reaches much further into a theme. The owner's first staging batches after STE-308 came back niche and too precise. Round 5 (`--config test/fixtures/question-eval/round-5.json`) generates the same 15 questions per theme three ways:

| Arm   | What it is                                                                   |
| ----- | ---------------------------------------------------------------------------- |
| **A** | One call of 15, as staging does today.                                       |
| **C** | Three calls of 5. Each call gets the batch so far as `existingExamples`.     |
| **P** | Calls of 2, the earlier rounds' size, each with the batch so far as history. |

The owner rates a seeded random sample of 4 questions per arm and theme (48 items), so each batch is rated from all positions, not only its first questions. No planted questions. Order: `generate` → `rating-page` → owner rates → `import-ratings` → `verify` → `score`. An agent hand-reads every generated question for repeats within a batch and reports only counts.

**Known gap:** staging also passes up to 30 of the topic's database questions as examples to avoid. This round has no database, so it tests batch size alone.

### Round 5 decision rules (fixed before any results)

1. **Batch size.** If C's owner keep rate beats A's by at least **15 points**, staging should generate in calls of 5. If P beats C by at least another 15 points, use calls of 2 or 3 instead.
2. **No effect.** If no arm beats A by 15 points, batch size is not the cause. Look next at the 30 database examples and the planner's forced angles.
3. **Repeats.** A split arm may have at most 1 repeated fact per 15-question batch, by hand-read.
4. **Correctness (reported, not a gate).** Pass, hold and fail counts from `verify` per arm on the rated sample.

### Round 5 outcome (2026-11-29)

| Arm               | Owner keep  | Owner knew the answer | Repeats within a batch (hand-read) |
| ----------------- | ----------- | --------------------- | ---------------------------------- |
| A: one call of 15 | 12/16 (75%) | 5/16                  | 0                                  |
| C: calls of 5     | 9/16 (56%)  | 4/16                  | 2 (at most 1 per batch)            |
| P: calls of 2     | 13/16 (81%) | 4/16                  | 2 (both in one batch)              |

1. **Batch size:** no arm beat A by 15 points. **Batch size is not the cause; staging keeps one call.**
2. **No effect, so look elsewhere:** the owner knew the answer to only about 30% of questions in every arm, and the notes say "too academic", "too date specific", "needs to be more specific". These match the planner's forced angles (when, record, connection). Next: replace the angle planner with a theme breakdown (CONTENT_STRATEGY.md section 4).
3. **Repeats:** C passes and P fails (2 in the Dinosaurs batch).
4. **Correctness:** `verify` not run; with batch size settled it would only measure hold rates. The owner caught one outdated record (the Olympic men's marathon).

**Harness gap found:** all three arms covered the same themes on one sheet, so the owner saw some facts once per arm and read them as duplicates. Future sheets that compare arms on the same themes must say so on the page, or use different themes per arm.

## Round 6: content strategy in Guardian (STE-309)

Round 5 showed batch size is not why staging questions are niche and academic. Guardian's prompt carried only the pillar's name from `CONTENT_STRATEGY.md`, and its planner forced angles such as "when", "record" and "connection" onto every batch. STE-309 adds an opt-in strategy mode (`options.strategy` in `server/lib/guardian.ts`):

- The prompts carry content strategy v2.2 (`server/lib/content-strategy-prompt.ts`): the audience and US content test, the design principles, the writing rules and the duplicate definition.
- A theme breakdown replaces the angle grid: fan-facing subtopics, each with a hook, one question per subtopic.
- In theme mode no pillar is targeted; each question is tagged with its best-fit pillar.
- The fact-check prompt uses the v2 audience rules and a 24-month FreshPrints window.

Round 6 (`--config test/fixtures/question-eval/round-6.json`) uses round 5's four themes so the results compare:

| Arm   | What it is                                                       |
| ----- | ---------------------------------------------------------------- |
| **A** | Guardian as staging runs it today: one call of 15.               |
| **S** | Guardian in strategy mode (`strategy: "theme"`): one call of 15. |

The owner rates a seeded random sample of 6 questions per arm and theme (48 items). Both arms cover the same themes, so the rating sheet says at the top that a fact may appear once per arm and is not a duplicate (round 5's harness gap). Order: `generate` → `rating-page` → owner rates → `import-ratings` → `verify` → `score`. An agent hand-reads every generated question for repeats within a batch, volatile records with no year and multi-part answers, and reports only counts.

**Known gap:** like round 5, there is no database, so the 30 topic examples staging passes are not tested.

### Round 6 decision rules (fixed before any results)

1. **Ship.** If S's owner keep rate beats A's by at least **15 points**, staging generation switches to strategy mode (a follow-up PR).
2. **Knowable.** S's "owner knew the answer" rate must be no lower than A's. A strategy that keeps more but asks things nobody knows has not fixed niche questions.
3. **Writing rules (hand-read, all 60 S questions).** No more than 1 volatile record or "current" fact without a year, no multi-part or list answers, and at most 1 repeated fact per 15-question batch.
4. **Correctness.** From `verify` on the rated sample: S's fail count is no higher than A's plus 1.
5. **Inconclusive.** If S beats A by less than 15 points but passes rules 2–4, do not ship. Rate a second sample before deciding.

Record the outcome of each rule in STE-309.

**Outcome (2026-12-08):** not shipped. Rules 1, 2 and 4 passed: keep rate 58% against 42%, owner knew the answer 88% against 54%, evidence fails 2 against 5. Rule 3 failed on one answer that named two people. The owner also flagged 5 strategy-mode questions for opening with commentary before a colon ("A gentle throwback:", a list of three clues). The theme breakdown's hooks were leaking into question text. Details: STE-309.

## Round 7: the v2.3 fix for strategy mode (STE-309)

Content strategy v2.3 changes three writing rules: the hook goes in the explanation, the question opens with a factual clue (no commentary lead-in, label or list of clues before a colon), and an answer is never a pair of names. The theme breakdown and Guardian's plan block say the hook is for the reveal only.

Round 7 (`--config test/fixtures/question-eval/round-7.json`) runs strategy mode alone on round 6's four themes, one call of 15 each. The owner rates 6 per theme (24 items). Results are compared with round 6's owner ratings of arm A (Guardian as staging runs it today) and arm S (strategy v2.2). An agent hand-reads all 60 questions for lead-ins, repeats, volatile facts without a year and multi-part answers, and reports only counts.

### Round 7 decision rules (fixed before any results)

1. **Lead-ins gone.** The hand-read finds no question that opens with commentary or a label before a colon, or a list of clues before a colon. The owner flags question structure on at most 1 of 24 (round 6 S: 5).
2. **Writing rules (hand-read, all 60).** No more than 1 volatile record or "current" fact without a year, no multi-part or list answers, and at most 1 repeated fact per 15-question batch.
3. **Still better than today.** Owner keep rate at least 15 points above round 6 A (42%), so at least 14 of 24. Owner knew the answer on at least 13 of 24 (round 6 A: 54%).
4. **Correctness.** `verify` fails on at most 3 of the 24 rated (round 6: A 5, S 2).
5. **Ship** if rules 1–4 all pass: a follow-up PR switches staging generation to strategy mode. If only rule 3 fails by 1 or 2 questions, rate a second sample before deciding. Otherwise, fix and rerun.

This round compares against another day's ratings, not a blind side-by-side, so read rule 3 as a floor rather than a precise measure.

**Outcome (2026-12-21):** not rated. 53 questions were generated and the hand-read passed rules 1 and 2. The owner chose to skip the rating, because the round tests the prompt fix alone on the small writing model. The next round tests the whole upgraded path instead (STE-333). Rules 3 and 4 were not measured, so nothing ships from this round.

## Round 8: the sourced pipeline (STE-333)

The STE-328 seeding batches were accepted almost without edits: 137 questions loaded, 3 owner edits, no errors found. `server/lib/guardian-pipeline.ts` makes Guardian work the same way:

1. A strong reasoning model plans fan-facing subtopics, aware of the topic's existing questions.
2. Each subtopic's Wikipedia articles are fetched **before** writing. The small model adds web notes for recent subjects.
3. The strong model writes from those sources, shown a few owner-approved questions as style examples.
4. Each draft is answered blind, then reviewed for taste (one answer, not a giveaway, natural, knowable, fun, honest difficulty).
5. Every claim in the question, the answer and each explanation sentence needs a quote found word for word in the sources. Unsupported explanation sentences are cut. Recent or changeable facts also need a second source outside Wikipedia.
6. Each draft is compared with the whole library for duplicates and giveaways, explanations included.
7. Failing drafts are rewritten from their sources, at most twice, and then dropped.
8. About 30% extra is drafted. Survivors are ranked side by side and picked to fit the difficulty mix.

Round 8 (`--config test/fixtures/question-eval/round-8.json`) runs this pipeline alone on five topics the owner approved, 5 questions each. "How famous apps and tech brands began" is the hard topic, at the owner's request; the other four are Easy and Medium, so the set holds about 4 Hard questions.

```sh
npm run eval:questions -- generate --config test/fixtures/question-eval/round-8.json \
  --library reports/<folder>/library-WITH-ANSWERS.json --max-usd 3
```

`--library` is an exported JSON array of the approved questions. Keep it in the gitignored `reports/` folder. The run writes two extra files: `sourced-WITH-ANSWERS.json` (full questions and their evidence) and `owner-review.md` (the owner's table).

**The owner never sees an answer in this round.** They review `owner-review.md`, which holds question text only. There is no rating page and no reveal step, because questions that pass are meant to go into the game.

### Round 8 decision rules (fixed before any results)

1. **Keep rate.** The owner accepts at least 23 of 25 with no edit (92%; seeding was 98%). If the pipeline delivers fewer than 25, the missing ones count as not accepted.
2. **Correctness.** A separate hand fact-check, done with sources and before the owner's review, finds no wrong answer and no false premise. Wrong explanation details are reported, and at most 1 is allowed.
3. **Writing rules (hand-read).** No multi-part answers, no commentary lead-ins, no volatile fact without a year, and no duplicate or giveaway within the set or against the library.
4. **Ship** if rules 1-3 all pass: a follow-up PR switches staging to the pipeline. If only rule 1 fails, by 1 or 2 questions, fix the causes and run a second set before deciding. Otherwise, fix and rerun.

Every generated question goes to the owner exactly as the pipeline delivered it, apart from any the hand check finds wrong: those are counted as failures and shown as such.

Report drafts written, rewritten and dropped by reason, time per topic and cost per accepted question.

### Round 8 outcome (December 22, 2026): passed

| Measure           | Result                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| Kept by the owner | 25 of 25 (needed 23)                                                                                        |
| Hand fact-check   | 0 wrong answers, 1 disputed explanation detail (limit 1), 1 question detail not confirmed outside Wikipedia |
| Drafts            | 35 written, 15 rewrites, 2 dropped (1 facts, 1 error), 8 spare                                              |
| Cost and time     | $1.37, about 6 cents per question kept, 7 minutes for 5 topics                                              |

The two doubtful details were removed before loading, so 2 of the 25 were edited after the owner's review. Counting those as edits still leaves 23 of 25.

**Difficulty was off.** The hard topic came back with 4 Medium and 1 Easy, and the owner found the meme questions hard although they were labelled Easy or Medium. The reviewer now estimates a correct rate instead of picking a label. Re-rating the same 25 questions moved only 1 of the 5 meme questions to Hard. The owner chose to leave difficulty for later (December 22, 2026).

The owner's decision: use this way of making questions, from topic to fact-check. See [make-questions.md](make-questions.md).

## Code

| File                                                 | Purpose                                                                                                  |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `server/lib/question-eval.ts`                        | Pure logic: spend tracking, prompts, blind sheet, CSV, rating parsing, judge parsing, statistics, report |
| `server/lib/question-eval.test.ts`                   | Unit tests and a full stand-in run with fake generators (no network)                                     |
| `script/question-eval.ts`                            | CLI: OpenAI, Wikipedia and file I/O                                                                      |
| `test/fixtures/question-eval/config.json`            | Round 1: themes, arms, anchors, models                                                                   |
| `test/fixtures/question-eval/round-2.json`           | Round 2: arms A and A2, planted false questions, verifier model                                          |
| `test/fixtures/question-eval/round-3.json`           | Round 3: arms A and T (theme brief + repeat filter), 8 owner-chosen themes, 3 games per theme            |
| `test/fixtures/question-eval/round-4.json`           | Round 4 (STE-305): arms A and H (Guardian with date, with and without theme history), round 3 themes     |
| `test/fixtures/question-eval/round-5.json`           | Round 5: batch size (one call of 15, calls of 5, calls of 2), 4 owner-chosen themes                      |
| `test/fixtures/question-eval/round-6.json`           | Round 6 (STE-309): Guardian as is vs. content strategy mode, round 5 themes                              |
| `test/fixtures/question-eval/round-7.json`           | Round 7 (STE-309): content strategy v2.3 mode alone, round 5 themes                                      |
| `test/fixtures/question-eval/round-8.json`           | Round 8 (STE-333): the sourced pipeline, five owner-approved topics                                      |
| `server/lib/guardian-pipeline.ts`                    | The sourced pipeline: plan, research, write, check, rewrite, pick                                        |
| `server/lib/content-strategy-prompt.ts`              | Content strategy v2.2 as generator instructions; its test keeps it in step with `CONTENT_STRATEGY.md`    |
| `server/lib/trivia-style-guide.ts`                   | Writer style guide v2 and judge calibration v2, written from round 1 owner notes                         |
| `script/question-eval-rating-page.html`              | Owner rating page template (no data; `rating-page` fills it per run)                                     |
| [trivia_quality_rubric.md](trivia_quality_rubric.md) | The definition of a good question                                                                        |
