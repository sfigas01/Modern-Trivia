# Making new questions, end to end

From a rough idea to questions in the game. Built in STE-333 from the steps that worked in the STE-328 seeding batches.

```mermaid
flowchart LR
  A[Rough idea, or none] --> B[Topic step]
  B --> C{Owner picks a topic}
  C --> D[Plan and write from sources]
  D --> E[Quality review]
  E --> F[Fact-check every claim]
  F --> G[Duplicate check]
  G --> H{Owner reviews, no answers}
  H --> I[Dry run, approval, load]
```

## 1. Find a topic

```sh
npm run make:questions -- topics                       # ideas from scratch
npm run make:questions -- topics --idea "road trips"   # sharpen a rough idea
```

Gives 5 topics that meet the four theme tests in [CONTENT_STRATEGY.md](../../CONTENT_STRATEGY.md) section 4, favouring what the library lacks. Each topic must prove it is deep enough: the model has to name at least 15 different subjects. Those subjects can be answers, so they are counted and never shown. Use `--avoid "topic; topic"` for ones already used or turned down.

## 2. Generate, review and fact-check

```sh
npm run make:questions -- generate --topic "Snacks from the gas station" --count 10
```

Runs the sourced pipeline (`server/lib/guardian-pipeline.ts`, described in [question_eval.md](question_eval.md) under round 8). It costs about $0.06 a question. Options: `--easy` and `--hard` set the share of each level (0 to 1), and `--max-usd` caps spending (default 2).

It writes two files to the gitignored `reports/make-questions/<run>/`:

- `owner-review.md`: the question text only, for the owner.
- `batch-WITH-ANSWERS.json`: the full questions. Never show or share it.

## 3. Review

The pipeline, `load:questions` and the staging page's older Guardian share one automatic check, `server/lib/question-gate.ts`. It stops a question when the game would mark words copied from the question as correct, or when it asks for several answers. The two Guardians rewrite such a question; the loader refuses the batch until it is fixed.

Check any doubtful fact by hand, then show the owner the table. Remove the questions they turn down from the batch file and make the edits they ask for.

## 4. Load

`npm run load:questions` does a dry run. Add `--apply` only after the owner approves that batch. See [apply-decisions.md](apply-decisions.md#loading-new-questions-ste-333).

## Needs

`.env.local` with `ADMIN_API_KEY` and `PROD_URL`, and `AI_INTEGRATIONS_OPENAI_API_KEY`. In a cloud session, set that key to any placeholder and set `NODE_USE_ENV_PROXY=1`.

## Not built yet

- The staging page still uses the older Guardian.
- Difficulty labels are rough. The owner can correct them in review.
