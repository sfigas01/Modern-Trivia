# Library playability check (STE-318)

A read-only check of every live question for the three playability problems the owner wants fixed before any taste or fun review:

| Check               | What fails                                                                                                              | How it is checked                                                                                                                            |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Correct**         | The question or the answer is wrong. A true answer attached to a question with an error in it also fails.               | The Wikipedia evidence check ([question_evidence.md](question_evidence.md)), then an agent web check with a second source for anything held. |
| **Unambiguous**     | More than one defensible answer, or the answer is an explanation rather than a fact. Answer length is a judgement call. | The evidence check's "other answers", plus an answer-shape screen (`checkAnswerShape`).                                                      |
| **Not a duplicate** | Another question tests the same fact, including reworded and **reversed** pairs.                                        | Candidate pairs, then a judge prompt that uses the owner's definition.                                                                       |

It does not judge fun, difficulty, audience fit or pillars. Those belong to a later taste pass.

## Duplicates: the owner's definition

Two questions are duplicates when a player who knows the answer to one would, from that knowledge, know the answer to the other. "Who holds the record for the most Olympic gold medals?" and "Michael Phelps owns what Olympic record?" are duplicates.

This differs from the generation gate's semantic detector ([semantic-dedup.md](semantic-dedup.md)), which deliberately treats "who is X?" and "what is X known for?" as different requests. The library check uses its own judge (`LIBRARY_DUPLICATE_SYSTEM_PROMPT` in `server/lib/library-check.ts`) and leaves the generation gate unchanged.

Candidate pairs are any two questions that:

- share an answer;
- have one question's answer (or an accepted answer of 4+ characters) inside the other's wording, which is the reversed case;
- have question embeddings, or question-plus-answer embeddings, at cosine similarity 0.55 or higher.

A judge call that fails leaves the pair **unresolved**, never "distinct", and the run is marked incomplete.

## How to run

```sh
npm run check:library -- --dry-run           # fetch and count; no AI calls
npm run check:library -- --limit 10          # trial on the first 10 questions
npm run check:library                        # full run, spend cap $8
npm run check:library -- --run <dir>         # resume; retries check_failed holds
```

Other flags: `--skip-evidence`, `--skip-duplicates`, `--max-usd <n>`.

It needs `.env.local` with `ADMIN_API_KEY` and `PROD_URL` (see [content-sweep-plan.md](content-sweep-plan.md)) and `AI_INTEGRATIONS_OPENAI_API_KEY`. In a Claude Code cloud session the proxy injects both keys, so use placeholders and add `NODE_USE_ENV_PROXY=1`:

```sh
AI_INTEGRATIONS_OPENAI_API_KEY=proxy-injected NODE_USE_ENV_PROXY=1 npm run check:library
```

The script only sends `GET` requests to the app, so it cannot change production data.

## Output

Everything goes to `reports/library-check/<runId>/` (gitignored, files mode 0600):

| File           | Contents                                           | Contains answers? |
| -------------- | -------------------------------------------------- | ----------------- |
| `results.json` | Evidence results, answer-shape flags, judged pairs | **Yes**           |
| `flagged.json` | Question ids and flag kinds                        | No                |
| `summary.md`   | Counts only                                        | No                |

**The owner also plays.** Do not show `results.json`, quotes, article titles or other answers to the owner, and do not paste them into Linear, GitHub or chat. The owner reviews a spoiler-free table: the question, why it failed, and a suggested fix or drop, with ⚠ where the fix hints at the answer.

## Cost and time

Measured on the trial run: about half a cent per question for the Wikipedia check. A full run of the 383-question library costs about $2–4 and takes about 15–20 minutes, mostly from polite Wikipedia request spacing.

## Code

| File                               | Purpose                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------- |
| `server/lib/library-check.ts`      | Pure logic: answer shape, candidate pairs, judge prompt and parsing, summary  |
| `server/lib/library-check.test.ts` | Unit tests, including the owner's reversed-pair example and summary redaction |
| `script/library-check.ts`          | CLI: production GETs, OpenAI, Wikipedia, spend cap, resumable output          |
