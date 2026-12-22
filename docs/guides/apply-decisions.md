# Applying library-review decisions (STE-319)

`npm run apply:decisions` applies the owner's approved decisions from a library review (STE-318, [library-check.md](library-check.md)) to production, safely.

## Rules it enforces

- **Dry run by default.** It prints an answer-free list (row, question id, which fields change) and writes nothing. `--apply` is required to write.
- **Never deletes.** Retiring a question sets `status` to `rejected`. Games only serve `approved` questions, so a retired question is out of play and can be restored. The plan schema refuses any other status, and the script never calls `DELETE`.
- **Only planned fields.** A plan may change `question`, `answer`, `acceptableAnswers`, `explanation`, `sourceUrl`, `sourceName` and `status` (retire only). Values that already match are skipped, so a rerun after an interruption sends only what is left.
- **Logged twice.** Each edit goes through `PATCH /api/admin/questions/:id/field`, which records old and new values in the server's question changelog. The script also appends every edit to a local undo log.
- **Small batches, read back.** A first batch of 5 (`--first`), then batches of 20 (`--batch`). After each batch it reads the questions back and stops if any field doesn't hold its new value.
- **Complete reads.** The admin question list sorts by `createdAt` only, and most questions share an import timestamp, so one paging pass can skip rows. The script pages several ways until it has as many questions as the endpoint's total, and refuses to run otherwise.
- **Rate limits.** The app allows about 100 requests a minute; on HTTP 429 the script waits and retries.

## How to run

```sh
npm run apply:decisions -- --plan <plan.json>                    # dry run
npm run apply:decisions -- --plan <plan.json> --apply --limit 5  # first 5 questions only
npm run apply:decisions -- --plan <plan.json> --apply            # the rest
npm run apply:decisions -- --undo <applied-….jsonl>              # dry run of an undo
npm run apply:decisions -- --undo <applied-….jsonl> --apply      # reverse that run
```

Undo restores old values newest-first and skips any field someone changed after the run. It needs `.env.local` with `ADMIN_API_KEY` and `PROD_URL` (see [content-sweep-plan.md](content-sweep-plan.md)).

## The plan file

A JSON array; each entry is one question:

```json
{
  "row": "B12",
  "id": "<question id>",
  "reason": "fix wording (owner approved)",
  "changes": { "question": "…", "answer": "…", "acceptableAnswers": ["…"], "explanation": "…" }
}
```

Plans and undo logs contain answers. Keep them in the gitignored `reports/` folder and never paste them into Linear, GitHub or chat: the owner also plays.

## After applying

Editing a question that has a stored Wikipedia check marks that check `edited_after_check`. Re-run the check on the edited questions (`checkQuestionsEvidence` in `server/lib/question-evidence.ts`) so the stored result matches the new wording.

## Code

| File                                 | Purpose                                                                                      |
| ------------------------------------ | -------------------------------------------------------------------------------------------- |
| `server/lib/apply-decisions.ts`      | Pure logic: plan schema, edit planning, undo, batching, answer-free summary, read-back check |
| `server/lib/apply-decisions.test.ts` | Unit tests                                                                                   |
| `script/apply-decisions.ts`          | CLI: production reads and logged PATCH writes, undo log, retries                             |

# Loading new questions (STE-333)

`npm run load:questions` adds new, owner-approved questions to production with the same safety steps. `apply:decisions` can only change questions that already exist.

```sh
npm run load:questions -- --batch-file <batch.json>                    # dry run
npm run load:questions -- --batch-file <batch.json> --apply --limit 5  # first 5 only
npm run load:questions -- --batch-file <batch.json> --apply            # the rest
npm run apply:decisions -- --undo <loaded-….jsonl> --apply             # take a run out of play
```

- **Dry run by default.** The summary shows rows, ids, categories and levels, never question text or answers.
- **Refuses the whole batch** if a question fails the schema or has a high-severity quality finding, if its text is already in the library, or if its id belongs to a different question.
- **Safe to rerun.** Each question carries a fixed id, so questions already loaded are skipped.
- **Small batches, read back.** 5 first, then 20 at a time. It stops if a question doesn't read back as sent.
- **Undo never deletes.** The log works with `apply:decisions --undo`, which sets the loaded questions to `rejected`.

The batch file is a JSON array of `{ "row": "1", "question": { …full question, with a UUID "id" and "status": "approved" } }`. It contains answers, so keep it in the gitignored `reports/` folder with `WITH-ANSWERS` in its name.

| File                                | Purpose                                                  |
| ----------------------------------- | -------------------------------------------------------- |
| `server/lib/load-questions.ts`      | Pure logic: batch schema, checks, summary, read-back     |
| `server/lib/load-questions.test.ts` | Unit tests                                               |
| `script/load-questions.ts`          | CLI: production reads and writes, undo log               |
| `script/admin-api.ts`               | Admin API access shared with `script/apply-decisions.ts` |
