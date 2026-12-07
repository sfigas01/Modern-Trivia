# Library review guide

How to review the question library for playability, and how to recommend what happens to each flagged question. It records what the owner's first full review (2026-11-29, STE-318 / STE-319) taught us, so every later sweep (STE-320) starts from it.

The owner also plays. **Never show the owner an answer** unless they ask for it on a specific question. Plans, logs and full results that contain answers stay in the gitignored `reports/` folder.

## The three playability checks

A question passes only if all three hold. Fun, difficulty and audience fit are a separate, later pass ([trivia_quality_rubric.md](trivia_quality_rubric.md)).

1. **Correct.** The question **and** the answer are right together. A true answer attached to a question with an error in it fails, for example a false premise ("Which streaming service did Netflix start as?") or a wrong detail in the clue.
2. **Only one answer.** A knowledgeable player cannot give a different answer that is also correct, and the answer is a fact, not an explanation. Spelling variants and short or full names of the same answer are fine.
3. **Not a duplicate.** No other question tests the same fact, including rewordings and **reversed pairs**: "Who holds the record for the most Olympic gold medals?" duplicates "Michael Phelps holds what Olympic record?"

### Test each check on its own

- **Correctness** needs a source. Use the Wikipedia evidence check ([question_evidence.md](question_evidence.md)). For anything about dates, records, "firsts" or "current" facts, confirm on the web with a second source when Wikipedia holds it.
- **Only one answer needs its own test.** The Wikipedia check only reports other answers when the article happens to mention them. In the first sweep it confirmed "Which Canadian actor stars in Letterkenny?" because the intended actor is correct, and never noticed the rest of the cast. Ask a model directly, for every question: "could a knowledgeable player give a different answer that is also fully correct?" Then review what it flags: in the first run, 16 of 26 flags were real.
- **Duplicates** need the owner's definition (knowing one answer gives away the other, in either direction). Since STE-322 the generation gate uses this definition too, so new questions that reverse a library question are withheld at generation. The library sweep keeps its own judge for whole-library runs.

## Recommending an action

| Situation                                                                                                                                            | Recommend                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The topic is good and a single-answer version exists                                                                                                 | **Rewrite.** Rescue before retiring: in the first review the owner turned 9 of Claude's 22 "retire" recommendations into rewrites.                                                 |
| The fact keeps changing: box-office rankings, "highest-grossing as of…", counts that vary by year or by Games, records that are often tied or broken | **Retire**, unless the year can anchor it ("In 2024, who became the first…").                                                                                                      |
| The fact is obscure or too specific for a mixed room ("too specific", "this is a hard question")                                                     | **Retire.**                                                                                                                                                                        |
| Two questions duplicate each other                                                                                                                   | Keep the better-worded one and retire the other. If both are good, reword one so it tests a different fact (for example, drop the year from one when the other asks for the year). |
| A question gives away another question's answer without testing the same fact                                                                        | The owner's call. Show both questions and let them choose.                                                                                                                         |
| The question needs several accepted answers to be fair                                                                                               | **Reword the question** so it has one answer, rather than widening the accepted list.                                                                                              |

## Writing a proposed rewrite

Write every proposal in the owner's style, and show it to the owner **without the answer**:

- **Lead with a clue players can reason from.** A short setup, then the ask. Example of the shape: _"Unlike New York bagels, which are boiled in malted water, Montreal-style bagels are poached in water sweetened with what natural ingredient before baking?"_
- **One short answer the game can mark.** The game checks one typed answer with fuzzy matching, so never ask for a list ("name 4 of the members") and avoid two-part answers. List accepted spellings and short forms.
- **Pin down the one answer with a real detail.** "Which Canadian actor plays Ricky on Trailer Park Boys?", not "Which Canadian actor is known for Trailer Park Boys?" Use the character, the role, the year or the first time something happened.
- **Put the year in anything that can change**, and say "first" only for a real first.
- **Keep the common wrong guess open.** "According to the U.S. Geological Survey, what is the longest river in the United States?" works because most players guess the Mississippi. Don't rule that guess out in the question.
- **Don't make the answer obvious** ("Which company did Bill Gates and Paul Allen found in 1975?" was rejected) and **don't lean on an obscure detail** (naming the restaurant credited with tiramisu was rejected).
- **Don't put the answer, or an accepted answer, in the question**, including nicknames: a question that says "nicknamed golden blood" must not accept "golden blood".
- **Write a new explanation** whenever the answer or the key detail changes. It's what players see after answering, so it must be correct too.
- Add a one-line **"why it works"** for the owner.

### Check proposals before the owner sees them

Run every proposed question and answer through the Wikipedia check **and** the one-answer test before it goes on the review page. In the first review the rewrites were checked after they were applied, and 7 of 45 failed on a wrong detail: a year off by one, a "first" that was really a second, an actor credited in two films instead of one. When the check ran first (section D), it caught the one wording error before it went live.

## The review page

The owner reviews on a private page (an artifact with an owner-only database) that shows, for each flagged question: the question as players see it, the problem, the recommendation and the proposed rewrite, with no answers. Cards whose text hints at an answer stay blurred until the owner chooses to show them. Each card has five options:

- **Accept recommendation**
- **Keep as is**
- **Fix the Q&A pair** (the owner describes the change in a note)
- **Retire**
- **Need more info** (answered in chat, with spoilers on that question only)

Read the owner's notes even when no button is pressed: in the first review several notes said "retire" before that button existed.

## Applying decisions

Use `npm run apply:decisions` ([apply-decisions.md](apply-decisions.md)): a dry run first, then a batch of 5, then the rest in batches, with every batch read back. Retiring sets `status` to `rejected`, which takes the question out of play without deleting it. Every run writes an undo log. When an owner's decision is unworkable (for example, the father whose name the books never give), hold that row and ask, rather than guessing.

## Running a sweep: known issues

- **Admin list paging.** `GET /api/admin/questions` sorts by `createdAt` only, and most questions share an import timestamp, so one paging pass can repeat or skip rows. Read until you reach the reported total (the scripts do this); STE-320 tracks the server fix.
- **Rate limits.** The app allows about 100 requests a minute per address. Retry on HTTP 429.
- **Wikipedia throttling.** Cloud machines are treated as anonymous traffic and slowed to about one question a minute. The owner's Wikimedia personal access token, saved as a network secret for `en.wikipedia.org` on the cloud environment, raises that to about 20 a minute.
- **OpenAI spend limit.** The project has an enforced spend cap. A full run of the library costs about $2–3 (Wikipedia check, duplicates, one-answer test). A monthly run of new and edited questions costs well under $1. When the cap is hit, every check comes back "check failed": that is a budget problem, not a verdict.
