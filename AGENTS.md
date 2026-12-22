# Modern Trivia Agent Manual (Shared)

This file is shared across `AGENTS.md` and `CLAUDE.md`. Both must contain identical content. (`replit.md` was retired when the app moved from Replit to Railway, STE-219.)

Multiple agents work on this repo (Claude Code, Codex, Antigravity). Expect uncommitted changes from other sessions.

## Sync Contract

1. If any rule is added/changed/removed in one file, mirror it in the other in the same change.
2. Both files are equal entrypoints; neither is canonical-only.
3. If sync cannot complete in one pass, add a mismatch note in both files.

## Linear as Shared Memory

Linear (Modern Trivia project) is the source of truth for priorities, status, and context. All agents must keep it current.

1. **Before starting work:** Read the full issue description and comments for context. Check that no one else is already working on it (status should not be `In Progress`).
2. **When starting work:** Move the issue to `In Progress`, and comment your branch name on the issue (for example "Working on branch `claude/xyz`"). Cloud sessions use random branch names, so Linear can't link the branch to the issue until a PR opens; the comment lets other agents find the work.
3. **When opening a PR:** Move the issue to `In Review`. Include the Linear issue ID (e.g., `STE-XX`) in the PR title or description.
4. **When work is blocked or paused:** Comment on the issue explaining why, so other agents and the user have context.
5. Do not assume a static priority unless explicitly reflected in Linear.

## Security Rules

1. Never commit `.env` files, API keys, credentials, or secrets.
2. Use `.env.example` as the reference template for environment variables.
3. Put production secrets in Railway service variables (Modern Trivia project → `modern-trivia` service → Variables).
4. If hardcoded secrets are found, stop and flag immediately.

## Admin API & Content Sweep Tooling

Scripts in `scripts/` run admin operations against a deployed app over HTTP without a browser login, using an API key. This powers the content quality sweep (STE-238); see `docs/guides/content-sweep-plan.md` for the full plan and endpoint reference.

### Access mechanism

- A request carrying `Authorization: Bearer <ADMIN_API_KEY>` bypasses the sign-in session and acts as the admin whose `users.id` is `ADMIN_API_KEY_USER_ID`. Implementation: `server/auth/auth.ts`.
- Required env vars are documented **by name only** in `.env.example`: `ADMIN_API_KEY`, `ADMIN_API_KEY_USER_ID`, `PROD_URL`.
- **Claude Code cloud sessions:** the owner's cloud environment injects the production key into requests to `superquestly.up.railway.app`. Before running the scripts, create `.env.local` with `ADMIN_API_KEY=proxy-injected` and `PROD_URL=https://superquestly.up.railway.app`. Never replace the placeholder with the real key. Details: `docs/guides/content-sweep-plan.md`.

### Secret handling (required)

1. `ADMIN_API_KEY` grants full admin access — treat it as a credential, not config.
2. Store it only in Railway variables (prod) and a local, gitignored `.env.local`. Never in `.env.example`, source, or docs.
3. Never commit it or paste it into chat, PRs, issues, commit messages, logs, or reports. Scripts read it from `.env.local` at runtime — never hardcode, echo, or print it.
4. Rotate with `openssl rand -hex 32`; rotate immediately if it is ever exposed.

### Running the sweep

- `npx tsx scripts/content-sweep.ts` — read-only; writes **answer-redacted** reports to `reports/` (gitignored). Reports must never contain answers (the operator may be a player).
- **Answer secrecy, all review tools:** anything shown to the owner (summaries, review tables, review pages, chat, Linear, GitHub) never contains answers. Full results that a reviewing agent needs to judge flagged questions may contain answers only in private, gitignored files whose names say so (for example `reports/library-check/<run>/results-WITH-ANSWERS.json`). Never open, paste or summarize those files for the owner unless they ask about a specific question.
- `npx tsx scripts/content-sweep-apply.ts [--phase=tags|acceptable] [--apply]` — defaults to dry-run; `--apply` is required to write. Never deletes; logs every change to `reports/`.

### Library playability review (STE-318 / STE-319)

- Follow `docs/guides/library-review-guide.md` when reviewing the library: three checks (correct, only one answer, not a duplicate), rescue before retiring, proposals in the owner's style, and every proposal fact-checked **before** the owner sees it.
- `npm run check:library` is read-only; `npm run apply:decisions` defaults to a dry run, applies in small batches with read-back, never deletes (retire = status `rejected`) and writes an undo log.
- Never show the owner an answer unless they ask about a specific question.

### Content strategy and the generator (STE-309)

- `CONTENT_STRATEGY.md` sections 1, 2, 4 and 5 reach generation through `server/lib/content-strategy-prompt.ts`. When either changes, change the other in the same PR; `content-strategy-prompt.test.ts` fails when their numbered rules differ.
- Prompt changes that steer generation are proven with an eval round (`docs/guides/question_eval.md`) before production uses them.

## Git, Branch, and Worktree Rules

### Core workflow

1. Never push directly to `main`; use pull requests.
2. CI must pass before merge.
3. Do not bypass hooks with `--no-verify`. Pre-commit hooks run `lint-staged` (eslint + prettier) and `tsc --noEmit`.
4. Pull or rebase from `main` before pushing to avoid merge conflicts.
5. Keep commits atomic: one logical change per commit. Do not bundle unrelated changes.
6. Never commit generated files (`node_modules/`, `dist/`, `.DS_Store`, build output).
7. Use issue-linked branch names:
   - `feature/STE-XX-short-description`
   - `fix/STE-XX-short-description`
   - `chore/STE-XX-short-description`
   - `docs/STE-XX-short-description`
   - `codex/ste-XX-short-description` (Codex-specific)

### Hygiene requirements

1. At task start and before handoff, check git state:
   - `git status --short --branch`
   - `git worktree list`
   - local branch inventory
2. Review temporary worktrees when done. Preserve worktrees tied to active work, planning, or open PRs. Remove an inactive worktree only after the checks and explicit approval in `.agent/workflows/git-cleanup.md`.
3. Inspect every registered worktree before cleanup. If any is dirty, stop all cleanup and report its path and changed files. Never automatically stash or commit another session's changes. Inaccessible worktrees block cleanup, except permanently missing, unlocked records explicitly marked prunable and verified inactive under `.agent/workflows/git-cleanup.md`; pruning requires approval of the exact previewed record set.
4. Branch deletion requires candidate-specific approval and verification of merge, PR, issue, and worktree status. A missing upstream, detached HEAD, or branch prefix is not proof that work is disposable. Do not force-remove worktrees or run blanket deletion commands. A verified squash-merged branch may use candidate-specific `git branch -D` only after the workflow's PR-head, integrated-patch, unique-work and inactivity checks, with separate explicit approval for that exact force deletion.
5. Handoff should leave a clean working tree unless the user asked to preserve local changes; if anything remains, provide a concise inventory.

### Worktree continuation guardrails

1. Before continuing work in an existing worktree, verify it still maps to an active issue/task and has not already been completed.
2. Treat the worktree as "do not continue" and warn the user when any of these are true:
   - the current branch is already merged into the target base branch
   - the linked PR is merged/closed, or the linked Linear issue is `Done`/`Canceled`
   - the worktree has unrelated dirty changes from a different task and the user did not explicitly ask to preserve them
   - issue-specific work is being done directly on `main` instead of an issue branch/worktree
3. If a "do not continue" condition is hit, stop and provide a concise warning plus the recommended next step (new branch/worktree, cleanup, or explicit override).
4. Do not silently continue after warning; require explicit user confirmation to override.

### Parallel session rules

These rules apply whenever two or more agent sessions (Claude, Codex, or any combination) are running concurrently on independent issues.

1. **One worktree per session, always.** Never share a worktree between sessions. Each session must have its own dedicated folder on disk, on its own branch. One session = one worktree = one branch.
2. **Always start from latest main.** Before creating a worktree for a new session, pull main first:
   ```
   git checkout main && git pull
   git worktree add <path> <new-branch-name>
   ```
   Never branch from another feature branch. Always branch from `main`.
3. **Sync before resuming any idle worktree.** If a worktree has been idle while other PRs may have merged, pull main into the branch before continuing:
   ```
   git fetch origin && git merge origin/main
   ```
4. **Reinstall dependencies when the lockfile changed.** After pulling or merging `main` (rules 2 and 3), run `npm ci` if `package-lock.json` changed, so local packages match the code. A new worktree has no `node_modules`, so always run `npm ci` there. Otherwise a reused worktree can keep old major versions installed (for example Express 4 after the Express 5 upgrade) and fail type checks, tests or boot in confusing ways. To check after a merge:
   ```
   git diff --quiet ORIG_HEAD HEAD -- package-lock.json || npm ci
   ```
5. **Sync before opening or merging a PR.** Before opening a PR, and again immediately before merging, pull latest main into the branch and resolve any conflicts. Do not merge a PR whose branch has not been updated against current main.
6. **Merge PRs one at a time — never simultaneously.** When multiple parallel sessions finish, merge them sequentially. After each merge, every remaining open PR branch must pull the updated main before that PR is reviewed or merged.
7. **Check for overlapping work before starting.** Other agents and Claude Code projects work on this repo at the same time and can't see your session. Before writing code for an issue:
   - In Linear, check the issue isn't already `In Progress` or `In Review`, and read its comments for a branch name.
   - Run `npm run check:overlap -- --issue STE-XX --files <paths you plan to touch>` (directories work too). It lists open PRs and branches pushed in the last 14 days with commits not on `main`, from any agent, and flags any that share your files or issue. It is read-only and needs the GitHub CLI.
   - If it reports `OVERLAP FOUND` (exit code 1), stop and tell the user which PR or branch overlaps and on which files, before starting work. Parallel sessions should target different areas of the codebase where possible (e.g. one API, one client).

## Deployment (Railway)

Production runs on Railway (project **Modern Trivia**, service `modern-trivia`). Setup, variables and runbooks: `docs/guides/railway_deployment.md`.

1. Merging to `main` deploys production automatically. There is no separate host to sync.
2. The `preview` environment deploys a chosen branch against its own database. Use it for risky changes; never point it at production data.
3. **Schema changes must ship as SQL migrations** in `migrations/`. `runMigrations()` applies them at boot under an advisory lock. Nothing runs `drizzle-kit push` against an existing database on deploy (Replit used to), so a `shared/` schema change without a migration will not reach production.
4. Never print, paste or commit Railway variable values. Agents may read variable names and deploy logs; secret values are entered by the owner in the Railway dashboard.

### After each merge to `main`

1. Confirm Railway's production deploy for the merge commit succeeded and `https://superquestly.up.railway.app/health` returns 200 (Railway MCP `list-deployments` / `environment-status`, or `curl`). A failed deploy leaves the previous version serving: tell the owner and merge nothing else until it is fixed.
2. If the PR added a migration, confirm the deploy log shows `[migrate] Applied: <file>` with no errors.
3. Pull the merged `main` into the owner's main checkout (the first entry in `git worktree list`), but only when it is safe: it is on `main`, `git status --porcelain` is empty, and the update is a fast-forward (`git -C <main checkout> pull --ff-only origin main`). If any check fails (another branch checked out, uncommitted changes that may be another agent's work, or a non-fast-forward), do not stash, reset, switch branches or commit there: leave it and tell the owner what was found. Report the result either way.
4. Every remaining open PR branch merges the updated `main` before its own review or merge (see Parallel session rules).

## Commit Messages

Use Conventional Commits: `<type>(<scope>): <description>`

- Types: `feat`, `fix`, `chore`, `docs`
- Scopes should match area of change (e.g., `api`, `deps`, `client`)
- Imperative mood, lowercase, no trailing period
- Examples: `fix(api): validate count parameter`, `feat(client): add dark mode toggle`

## Testing

- Framework: Vitest (not Jest). Use `vitest` APIs.
- Test files: `*.test.ts` / `*.test.tsx`
- Run `npm test` before marking work complete.
- If tests fail: fix them. Do not skip, mock around, or ignore failures.
- User-facing flow changes should add or update an E2E test in `e2e/`.
- When adding a new route in `server/routes.ts`, add or update a corresponding integration test.

## Error Handling

- Server routes: try/catch with `console.error('Context:', error)` + appropriate HTTP status codes.
- Validation: use Zod schemas. Return 422 for validation errors, 400 for bad input, 500 for server errors.
- Do not swallow errors silently.

## Linear Parent Sync

When closing a sub-issue with a `parentId`, follow `.agent/workflows/linear-parent-sync.md` to sync the parent. This workflow verifies PR links, updates parent progress, and can be invoked standalone.

## STE-12 Parallel Plan

Before starting any `STE-12` child issue, read `docs/guides/ste_12_parallel_plan.md` in addition to the Linear issue and linked feature spec. After opening or handing off each PR for `STE-12`, review the current state of all `STE-12` child issues, including tickets owned by other agents, and recommend the next ticket to start based on that guide and current Linear status.

## Pull Requests

1. Include the Linear issue ID in the PR title (e.g., `feat(api): add endpoint [STE-42]`) or link it in the description.
2. Write a brief description: what changed and why. Reviewers should understand the PR without reading every diff.
3. Keep PRs focused on a single issue or feature. Split large changes into smaller PRs when possible.
4. Open completed PRs ready for review after validation. Do not create draft PRs unless the user explicitly requests a draft or approves an intentionally incomplete handoff.

## Quality Gates

CI gates (`.github/workflows/ci.yml`) must pass before merge. Fix failures, don't bypass.

- `docs/guides/ci_and_branch_protection.md` — required status-check name, all CI gates, and branch protection settings for `main`

## Documentation Confirmation

When finishing any task, **always confirm to the user what documentation was updated**. Report:

1. **What** was documented — issue state change, release notes, PR description, test coverage, README/guide edits, config changes, etc.
2. **Where** it lives — Linear issue ID + URL, GitHub release tag, file path, PR number, etc.

This applies to every task completion. Specific expectations:

- **Linear:** Move the issue to the correct state. Leave a closing comment summarizing what was shipped (what changed, what files, any trade-offs or follow-ups).
- **GitHub releases:** Create a release when shipping a user-visible fix or feature. Bug fixes → patch version (e.g. v0.5.1). New features → minor version (e.g. v0.6.0). Breaking changes → major version.
- **PR descriptions:** Must clearly describe what changed and why before requesting merge.
- **`CLAUDE.md` / `AGENTS.md`:** Update both files in sync whenever agent workflow rules change. See Sync Contract above.

Do not report a task as complete until documentation is confirmed. The user's signal that this is working: every task handoff includes an explicit "Documentation updated" confirmation listing the what and where.

## References

- Product context: `README.md`, `docs/PRODUCT_ROADMAP.md`
- Guides and standards: `docs/guides/`
- Documentation standards: `docs/guides/documentation_standards.md`
- QA work: read `docs/guides/qa_instructions.md` first
- Workflows: `.agent/workflows/`

## Permission Gate

1. Ask for explicit approval before any major action:
   - Implementing or changing product behavior
   - Editing more than 1-2 source files
   - Dependency changes, database migrations, or CI/workflow changes
   - Any destructive git action (`reset --hard`, branch delete, force push, rebase)
2. Do not ask for approval for minor actions:
   - Read-only inspection commands
   - Small git hygiene commands (`git status`, `git diff`, `git log`, `git worktree list`, `git branch --list`, `git add`)
3. For major actions, pause and ask: "Proceed with <action>?"

## When Uncertain

1. Flag uncertainty early.
2. Preserve data integrity over speed.
3. Ask one focused clarification when needed.
