# The quality loop (STE-349)

How real games feed back into better questions. Every miss becomes a permanent test.

```mermaid
flowchart LR
  A[Make questions] --> B[Owner reviews]
  B --> C[Load to the game]
  C --> D[People play]
  D --> E[Every miss becomes a test]
  E --> A
```

The [eval rounds](question_eval.md) test how questions are **made**. The two checks here test what players **get**. Both are free and make no AI calls.

## Eval 1: fair marking

Does the game accept fair answers and refuse wrong ones?

```sh
npm run eval:marking              # the committed cases
npm run eval:marking -- --live    # also replay live player disputes
```

- The cases are in `test/fixtures/benchmark/answer-marking.json` and run with `npm test`. They test both directions, because an eval that only rewards accepting answers teaches the game to accept anything.
- `knownGap: true` marks a case the game gets wrong today. The tests fail if any other case breaks, and also if a known gap starts passing, so that the flag is removed and the fix is kept.
- `--live` replays every dispute a room or the owner has ruled on against the questions as they are now. It also lists live questions that accept another question's answer; a person has to look at those, because two answers can differ only in spelling. It needs `.env.local` (see [content-sweep-plan.md](content-sweep-plan.md)).

**Adding a case.** The repository is public and the owner plays, so never copy a live question's answer. Write a twin: a different answer that fails for the same reason.

## Eval 2: live library rules

Does any live question break a basic rule?

```sh
npm run check:rules
```

- Runs the static audit on the live library, plus two rules: the game marks words copied from the question as correct (serious), and the question asks for several answers.
- It reads the public questions endpoint, so it needs no key. It exits 1 on a serious finding and 2 if it can't read the library.
- `.github/workflows/question-quality-audit.yml` runs it every two weeks. Run it after every load or edit too.

In a cloud session, add `NODE_USE_ENV_PROXY=1` to either command.

## Reviewing disputes

1. Run `npm run eval:marking -- --live` for the ids. Judge the disputes privately.
2. Show the owner a numbered batch, with the question and the problem and never the answer or what was typed. Follow [library-review-guide.md](library-review-guide.md).
3. Apply approved changes with [apply:decisions](apply-decisions.md): dry run, approval, apply.
4. Add a twin case if the marking was at fault.
5. With the owner's approval, close the reviewed disputes:

```sh
npm run close:disputes -- --plan <plan.json>            # dry run
npm run close:disputes -- --plan <plan.json> --apply
npm run close:disputes -- --undo <closed.jsonl> --apply # reopen them
```

The plan is a list of `{ "id", "status": "resolved" | "rejected", "reason" }`, and the reason must not contain an answer. The script only touches pending disputes and never deletes. Its note starts with "Closed after review", which tells eval 1 that nobody ruled on the answer itself.

## Answer secrecy

Both commands print ids, rules and counts only. Their reports can be shown to anyone.

## Code

| File                                | Purpose                                      |
| ----------------------------------- | -------------------------------------------- |
| `server/lib/answer-marking-eval.ts` | Scoring, dispute replay and confused answers |
| `script/answer-marking-eval.ts`     | CLI for eval 1                               |
| `server/lib/close-disputes.ts`      | Closing and reopening reviewed disputes      |
| `script/close-disputes.ts`          | CLI for closing disputes                     |
| `server/lib/live-library-rules.ts`  | Rules and the answer-free report             |
| `script/live-library-rules.ts`      | CLI for eval 2                               |
