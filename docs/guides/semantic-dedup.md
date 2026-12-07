# Semantic duplicate and conflicting-answer detection (STE-26, STE-322)

The generation gate and the admin quality sweep share one detector
(`server/lib/duplicate-detector.ts`). It finds candidate pairs cheaply, then asks
the shared trivia model configuration (currently GPT-5.4 mini with reasoning
disabled) to call each pair equivalent, conflict, distinct or uncertain.
Similarity alone does not prove contradiction. Equivalent spellings and aliases
must not become answer conflicts.

## What counts as a duplicate (STE-322)

The detector uses the owner's definition from `CONTENT_STRATEGY.md` section 5:
two questions are duplicates when knowing one answer gives away the other, **in
either direction**. That includes rewordings and **reversed pairs**, where one
question names the other's answer and asks for what the other used as its clue.
"Who holds the record for the most Olympic gold medals?" duplicates "Michael
Phelps holds what Olympic record?"

- A reversed pair whose answers match each other's clues is a duplicate. One
  whose answers cannot both be true (the second question names a different
  record holder) is a conflict.
- **Different facts about the same person or thing stay distinct**: "Who wrote
  Hamlet?" and "In what year was William Shakespeare born?" A question that
  merely names another question's answer, without testing the same fact, is not
  a duplicate. The library review guide leaves those to the owner.
- Time periods, editions and qualifiers still separate facts (the 2010 host vs
  the 2014 host).

Before STE-322 the judge treated "an identity and a property of that identity"
as different requests, so reversed pairs passed as distinct. The library sweep
(STE-318) already used the owner's definition with its own judge; the gate now
matches it and shares its text helpers (`answerAppearsIn`,
`questionAndAnswerText` in `server/lib/library-check.ts`).

## Finding candidate pairs

A pair goes to the judge when any of these holds:

- the questions are identical, or at least 0.80 similar as strings;
- the answers are at least 0.70 similar as strings;
- the question-only embeddings are at least 0.55 cosine-similar;
- **(STE-322)** the question-plus-answer embeddings ("question Answer: answer")
  are at least 0.55 cosine-similar, which puts a reversed pair close together;
- **(STE-322)** one question's wording contains the other's answer as a whole
  phrase. Answers shorter than four characters are ignored as too generic.

Exact questions with identical normalized answers skip the judge. Every other
candidate, including fuzzy text matches, is adjudicated. Embeddings use
text-embedding-3-small with 1536 dimensions; see the
[official embedding guide](https://developers.openai.com/api/docs/guides/embeddings).

Question-plus-answer vectors are computed fresh on every run and never stored:
the cache holds one question-only vector per question, and adding a second kind
would need a migration. On the current library this costs about 2 seconds and a
fraction of a cent per run.

**Library measurement (2026-12-07, 358 approved and pending questions, embeddings
only).** Over the whole library the old rules find 174 candidate pairs. The
question-plus-answer vectors add 42 and the answer-in-question rule adds 94. A
generated batch is compared with the whole library: for a 20-question batch,
sampled from the library, the judge sees about 34 pairs on average (19 before),
95th percentile 56 and worst case 97. That is well under the 500-pair cap, so the
wider search should not make generation fail as incomplete.

## Validation record — 2026-12-07 (STE-322)

All five pair sets were run live on main's gate ("before") and then on this
change ("after"), one run at a time, against the same labels. The labels use the
owner's definition, so `blind-extra-negative-23` (a reversed pair) counts as a
duplicate in both runs. Duplicate and conflict results are TP/FP/FN.

| Set (pairs)                    | Before: duplicates | Before: conflicts | After: duplicates | After: conflicts | Accuracy before → after |
| ------------------------------ | ------------------ | ----------------- | ----------------- | ---------------- | ----------------------- |
| `semantic-reversed-eval` (41)  | 1/0/14             | 0/0/10            | 14/0/1            | 6/0/4            | 41.5% → 87.8%           |
| `semantic-reviewed-eval` (140) | 50/0/0             | 40/2/0            | 50/0/0            | 40/0/0           | 98.6% → 100%            |
| `semantic-pairs` (130)         | 50/0/0             | 40/1/0            | 50/0/0            | 40/1/0           | 99.2% → 99.2%           |
| `semantic-holdout` (130)       | 50/0/0             | 40/6/0            | 50/0/0            | 39/0/1           | 95.4% → 99.2%           |
| `semantic-blind-eval` (170)    | 73/4/5             | 38/1/2            | 76/3/2            | 40/1/0           | 92.9% → 96.5%           |

What this shows:

- **Reversed duplicates are now caught**: 14 of 15, up from 1. The miss is a
  reversed album pair (the band versus the album title, asked through its last
  track).
- **Different facts about the same thing stay distinct**: all 16 same-subject
  controls in the reversed set pass, and no existing duplicate was lost in the
  other sets. No new false duplicates appeared.
- **Reversed conflicts are only partly caught**: 6 of 10. The judge calls
  "Usain Bolt holds what Olympic record?" distinct from "Who holds the record for
  the most Olympic gold medals?" rather than a conflict. The same happens when a
  known work is credited to the wrong artist or composer. Such a question still
  passes the gate, but its claim is false, so the correctness gate (STE-308)
  should hold or fail it. A prompt fix was not attempted, so this set stays an
  untouched measurement.
- Main's gate gave 10 false conflicts on temporal or scope controls in this run
  (6 in the holdout set); the new prompt gave 2. That gap is not claimed as an
  improvement until a repeat run confirms it: the model's answers vary run to run.
- Gate results: the reviewed and holdout sets pass the acceptance gates after the
  change. The other sets fail them both before and after. `semantic-pairs` fails
  on one false control conflict (a different control each run). The blind set's
  remaining misses are mostly the label problems recorded earlier in this guide.
  The reversed set fails only on conflict recall.

Cost: about 724,000 input and 78,000 output tokens for both passes together,
under US$2.08 even at deliberately high ceiling prices. Runtime for the after
pass was about 13 minutes for 611 pairs. Reports (IDs and labels only) are in
the ignored `reports/ste322/` folder.

Labels were written by the implementation agent, not independently reviewed. The
reversed set is new and untouched by tuning, but it is small (41 pairs). Rerun
it after any prompt or model change:

```sh
npm run benchmark -- --semantic-pairs --live --input test/fixtures/benchmark/semantic-reversed-eval.json --json reports/semantic-reversed-benchmark.json
```

## Storage and deployment

Apply `migrations/0007_question_embeddings.sql` through the normal migration
runner before enabling the code. It creates an additive JSONB cache with a
question foreign key and delete cascade; no extension or dependency is added.
Do not run migrations against production merely to test this feature.

The cache stores question-only vectors, model, dimensions, purpose and a hash
of question plus answer. Every lookup checks those fields and vector validity.
Edits refresh lazily before the next comparison. Conditional writes skip rows
that changed or disappeared after the snapshot. Unsaved generated candidates
remain in memory. Backfill is lazy in batches of 64; valid cached batches can be
reused after an interrupted run. For a large cold corpus, run the sweep first.

Existing integration variables are `AI_INTEGRATIONS_OPENAI_API_KEY` and optional
`AI_INTEGRATIONS_OPENAI_BASE_URL`. A direct OpenAI key must use a compatible base
URL. Keep credentials in ignored local environment files or deployment secrets.

## Generation decisions and failures

Keep the public async `filterNovelQuestions(batch, existing)` contract. Ordinary
duplicates retain canonical winner selection. Every candidate participating in
a conflict is withheld, including both endpoints within a batch. A conflict with
an existing row withholds the candidate; it never overwrites the stored answer.
Uncertain pairs are withheld with a separate review-required reason.

Provider or cache failures make the check incomplete. Generation returns an
error before inserting any questions. Sweeps show an incomplete warning, failed
pair count and partial findings; the CLI exits nonzero after writing its partial
report. No incomplete result is a clean-library verdict. Successful generation
reports duplicate, conflict and uncertain drop counts separately.

Provider requests use 30-second timeouts and at most two SDK retries. A detector
run has a 120-second total deadline including cache work, provider retries and
adjudication; up to three adjudications run concurrently. At most 500 candidate
pairs are adjudicated in one run. Exceeding the cap is explicitly incomplete;
repeating an unchanged oversized sweep will not finish it. A larger-corpus
resumable sweep is a follow-up, not silently implemented by lifting cost limits.
Aborting the stage cancels provider requests and further retries. A cache SQL
operation already submitted may finish after the deadline; it cannot stage or
change a question. Generation is still stopped before insertion.

## Admin review and reports

Conflicts appear at high severity, with neither answer declared correct. No
automatic library correction, merge or deletion is performed. Dismissal keys
include the sorted pair, finding type and content hash. Older pair-only
dismissals intentionally do not suppress new versioned findings; edits and new
conflict classifications resurface for review.

The existing admin answer-reveal controls remain. Detector reasons use fixed,
answer-free text. CLI reports redact all free-text finding details, including
questions, answers, suggested rewrites and model reasoning. Logs contain counts,
model names, token usage where returned and timings, never provider error bodies.

## Validation and current limits

See `test/fixtures/benchmark/README.md` for both required live benchmarks. The
pair corpus contains synthetic controlled fixtures and is not a substitute for
sampling the real library. No precision or production latency claim is justified
until the live benchmarks and representative cold/warm corpus measurements run.
Unit tests exercise control flow using provider mocks; route tests and browser
tests cover user-visible status, withholding and dismissal behavior.

The STE-249 owner connects strategy quotas after this feature merges, using the
sequential routes.ts handoff recorded in both Linear cards. This branch does not
import the unmerged quota helper or change guardian.ts.

## Validation record — 2026-09-18

- TypeScript and production build pass. ESLint has zero errors and 23 existing warnings.
- 606 tests across 54 files pass; all four admin sweep/staging browser tests pass.
- PostgreSQL 16 disposable-database checks pass: migration idempotence, unsaved-ID
  exclusion, cache round-trip, conditional edit refresh and cascade deletion.
- Initial live pair run: 130 cases, 99.23% agreement, duplicate TP/FP/FN 49/0/1,
  conflict TP/FP/FN 40/1/0. One alias control was incorrectly classified as conflict.
- Clarified that adjudication compares answer referents rather than answer-writing
  quality. Rerun: 130/130 agree; duplicate TP/FP/FN 50/0/0, conflict 40/0/0;
  all 40 distinct controls pass, zero false alias/temporal conflicts, zero unresolved
  or incomplete pairs. Runtime 116.171 seconds, GPT-4o plus text-embedding-3-small.
- The rerun is regression evidence, **not an untouched held-out evaluation**: one
  fixture informed the prompt correction. A separate independently labeled set is
  still required before claiming the full held-out acceptance gate.
- Existing STE-28 live suite: 98.84% agreement (427/432 cells), with five case-level
  mismatches. The same five mismatch IDs occur on unchanged main. The CLI correctly
  exits nonzero; these failures were not suppressed or relabeled to get a green run.
- Configured source database refused connection, so no current-library timing or
  cache benchmark was obtained from it. No source database writes were attempted.

Original handoff (superseded by the integration record below): STE-26 merges first. STE-228 model-change PR #176 then
merges updated main and integrates its overlapping detector/test changes. Its
proposed model change requires fresh semantic accuracy measurements; GPT-4o
results cannot be presented as evidence for another model.

### Retrieval/scope follow-up

A second 130-pair set was frozen before evaluation and cross-checked by a separate
blinded GPT-4o labeling request. The annotator disagreed on two aliases; the labels
were retained because both strings identify the same referent. This is not
independent human annotation. Initial detector agreement was 86.92%, exposing
missed retrieval and outer-question attribute confusion. These cases then became
tuning examples. The retrieval threshold was lowered from 0.70 to 0.55 and the
prompt now distinguishes the outer requested attribute from an embedded question.
The corrected run passed the acceptance metrics at 99.23% agreement; it remains
regression evidence. Failed runs are retained locally under ignored reports/.

### Synthetic cache performance

Final settings, 60 synthetic questions from 30 paraphrase pairs, PostgreSQL 16:
1,770 pair comparisons completed with 30 semantic duplicates, no failures or
uncertain findings. Cold 7.642 seconds; warm 6.177 seconds. All 60 embeddings were
reused on the warm run (zero embedding calls). Cold embedding usage was 689 tokens;
adjudication used 9,737 total tokens per run and remains uncached by design.

At published rates this is a conservative ceiling of US$0.098 per run (all
adjudication tokens priced at the more expensive output rate, plus embeddings),
not a billing-statement measurement. See [GPT-4o pricing](https://developers.openai.com/api/docs/models/gpt-4o)
and [embedding pricing](https://developers.openai.com/api/docs/models/text-embedding-3-small).
This synthetic sample does not establish production-library latency. The configured
database was unavailable; the repository-seed transfer requires separate approval.

### Independent evaluation and readiness

The separate model-authored `semantic-blind-eval.json` contains 170 pairs: 77
labeled duplicates, 40 conflicts and 53 distinct pairs. Initial untouched outcome:
93.53% agreement; duplicate TP/FP/FN 74/7/3 (91.36% precision, 96.10% recall),
conflict 36/1/4 (97.30% precision, 90% recall), one protected-control false conflict.
**This did not meet acceptance.** The annotator supplied several incorrect or
ambiguous labels (including apparent duplicate questions labeled distinct), so
model authorship alone is insufficient gold-standard validation. No labels were
changed to improve reported scores; the initial redacted report is retained.

The output also exposed unsafe assumptions about unknown fictional aliases and
unspecified years. The adjudication prompt now requires affirmative evidence for
aliases and returns uncertain for time-varying facts with unestablished dates.
Once used for these corrections, this set also becomes regression evidence.
A trustworthy independently reviewed, untouched evaluation remains outstanding;
passing any corrected rerun must not be reported as completing that gate.

Synthetic cache measurements above predate this last prompt refinement; they
measure the same embedding implementation and retrieval threshold, not current
production end-to-end performance. The source-database connection and separate seed-data approval remain unresolved.
This stage of validation did not establish merge readiness; see the final result below.

### Structured adjudication refinement

The next correction requires a short scope/answer assessment before the verdict,
validated locally and constrained by a strict provider JSON schema. Assessments
can contain answers and are discarded; only fixed answer-free reasons are returned
or logged. The output cap is 512 tokens. Malformed/truncated responses remain
incomplete failures, never implicit distinct/equivalent decisions. Input and output
token counts are logged separately for measured cost estimates.

A fourth set, `semantic-reviewed-eval.json`, was independently authored as 40
relation records, then reviewed by the implementation agent before any detector
outputs. Pre-run edits corrected two inverted paraphrases, a repeated subject and
ambiguous survey/ranking scopes. Ten new alias and ten explicit temporal controls
bring it to 140 pairs: 50 duplicates, 40 conflicts, 50 distinct pairs. This is
agent-reviewed model annotation, not independent human review. It addresses the
label-quality problem before evaluation rather than modifying labels after seeing
results. Provenance and frozen hashes are retained under ignored reports/.

### Final pre-reviewed evaluation

With provider-enforced structured outputs, the unchanged 140-pair pre-reviewed set
passed in 182.384 seconds: duplicates TP/FP/FN **50/0/0**, conflicts **40/0/0**,
50/50 distinct pairs correct, zero false conflicts on alias/temporal controls,
zero unresolved pairs and zero incomplete calls. Precision and recall are 100%
for both detectors on this set. This is controlled, agent-reviewed evaluation;
it does not establish 100% accuracy on arbitrary production content.

The same fixture set's earlier run with unconstrained JSON stopped on an incomplete
call (74 cases unscored). That run is not accuracy evidence. The response-schema
hardening was prompted by failures in the separate cache test, not by changing
expected outcomes in this 140-pair set. Only one live evaluation is run at a time
to avoid competing for account rate limits.

### Final serial cache and legacy checks

Final structured-output implementation, one live workload at a time: the same
60-question synthetic corpus completed all 1,770 comparisons both cold (9.890 s)
and warm (8.739 s), with 30 duplicate pairs and no incomplete or uncertain pairs.
Cold usage: 689 embedding tokens plus 16,037 GPT-4o input / 1,229 output tokens;
warm: zero embedding tokens plus 16,037 input / 1,216 output tokens. At the linked
published rates, estimated cost is US$0.052396 cold and US$0.052253 warm, excluding
any provider/account-specific adjustments. Earlier concurrent runs with incomplete
calls are not successful timing measurements; failure categories are now redacted
and explicit. Current production-library scale remains unmeasured.

The final existing STE-28 run is 98.61% (426/432) agreement. Its strict CLI exits
nonzero on the same five baseline coherence/obviousness mismatches plus a fluctuating
obviousness result for `coherence-wrong-category`. These come from the unchanged
verifier; semantic duplicate/conflict labels have no mismatches. No baseline label
or failure gate was weakened. The broader verifier follow-up belongs with its owner.

Review evidence: 606 unit/integration tests, four browser flows, TypeScript, lint
(zero errors; 23 existing warnings) and production build pass. The controlled live
semantic accuracy gates pass on the pre-reviewed set. Reviewers must retain the
limits above: model-assisted labels are not human gold labels, an API/model change
requires rerunning evaluation, and production timing is not established by these
controlled workloads. Apply migration 0007 before deploying the feature. Nothing
has been applied to a production database.

### PR #177 review corrections

Migration 0007 now installs named CHECK constraints independently of table creation,
so a table previously created by `db:push` receives the positive-dimension,
JSON-array and vector-length checks. The Drizzle model declares matching checks
so subsequent schema pushes retain them. Fresh and precreated-table paths were
verified against disposable PostgreSQL 16, including a repeated migration,
rejection of all three invalid shapes, and preservation of existing valid rows.

The production-facing `scripts/content-sweep.ts` consumer now emits answer
conflicts at high severity, describes uncertainty as requiring review, and includes
all new types in its Markdown counters. Regression tests verify both pair endpoints
and confirm JSON/Markdown still redact answers. Importing the report builders no
longer starts the CLI or contacts the configured server.

To run the opt-in PostgreSQL regression, set `STE26_MIGRATION_TEST_DATABASE_URL`
to a disposable test database and run `npm test`. The normal test run omits these
two database tests unless that explicit test-only variable is supplied. Application
`DATABASE_URL` is never used by this test. The full opt-in run passed 612 tests.

### Integration after PR #176 merged

PR #176 merged to main as `ba4b9ae` before STE-26. This branch merges that main
commit and resolves the detector and test conflicts by retaining the semantic
pipeline while using `TRIVIA_AI_REQUEST_CONFIG`: GPT-5.4 mini, reasoning disabled,
`max_completion_tokens: 512`, and strict structured outputs. No prompt, expected
fixture label, retrieval threshold or failure gate was weakened. Embeddings remain
text-embedding-3-small. A request-contract regression protects the model options,
structured schema and abort signal. The verifier and generator are unchanged from
merged main; their changes in the merge commit originate in PR #176.

Validation of the combined implementation:

- 617 tests pass with the disposable PostgreSQL regressions enabled (615 plus two
  opt-in database tests). TypeScript, lint (zero errors; 23 existing warnings),
  production build and all four affected browser flows pass.
- The unchanged pre-reviewed 140-pair evaluation passes on GPT-5.4 mini in
  167.528 seconds: duplicate TP/FP/FN 50/0/0; conflict 40/0/0; all 50 distinct
  pairs correct; zero protected-control false conflicts, unresolved pairs or
  incomplete calls. This is a model-change regression on the existing controlled
  set, not a new independently human-labeled production evaluation.
- The broader live STE-28 suite records 429/432 cells agreeing (99.31%). Its strict
  runner exits nonzero for three existing verifier/label disagreements:
  `leak-answer-in-question` and `ambiguous-format` additionally flag obviousness;
  `multi-answer-single` additionally flags coherence. All semantic labels agree.
  The verifier source and model config exactly match merged main. These results
  are disclosed, not suppressed or relabeled; the full live suite is not green.
- The 60-question synthetic cache workload completes all 1,770 comparisons with
  30 duplicate pairs, zero uncertain pairs and zero failures: 11.668 seconds cold,
  8.305 seconds warm. The warm run reuses all 60 embeddings. This is controlled
  timing, not production-library performance or a new billing estimate.
- The CI-style `db:push` then `db:migrate` sequence passes in disposable PostgreSQL 16. No production schema or content was changed.

The earlier STE-26-before-STE-228 merge order is superseded: STE-228 is already
merged and its model switch is integrated here. STE-249 still takes the narrow
routes.ts quota-integration handoff after STE-26 merges. Revalidate against any
further main changes before merging PR #177.
