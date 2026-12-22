/**
 * Overlap check (STE-332) — READ-ONLY.
 *
 * Lists work already in flight on GitHub, from any agent or Claude Code project, and flags work
 * that touches the files or Linear issue you are about to start on:
 *   - open PRs, with the files they change
 *   - branches with commits not on main, pushed in the last --days days, with the files they change
 *     (cloud sessions use random branch names, so this is the only place their work shows up
 *     before a PR opens)
 * Linear issue IDs (STE-XX) are read from PR titles and bodies, branch names and commit messages.
 *
 * Usage:
 *   npm run check:overlap                                   # list active work
 *   npm run check:overlap -- --files server/routes.ts,client/src/pages
 *   npm run check:overlap -- --issue STE-123 --files shared/schema.ts
 *   Other flags: --days <n> (default 14), --self <branch> (default: current branch),
 *   --repo <owner/name> (default: origin remote), --base <branch> (default: main), --json
 *
 * Exit code: 0 no overlap (or no query), 1 overlap found, 2 error.
 * Needs the GitHub CLI (`gh`), signed in. It only sends GET requests.
 */
import { execFileSync } from 'child_process';

import {
  changedPaths,
  extractIssueIds,
  findOverlaps,
  isRecent,
  renderReport,
  staleReason,
  type ChangedFile,
  type ClosedPull,
  type WorkItem,
} from '../server/lib/overlap-check';

function parseFlags(argv: string[]): Map<string, string | true> {
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(token.slice(2), next);
      i++;
    } else {
      flags.set(token.slice(2), true);
    }
  }
  return flags;
}

function listFlag(value: string | true | undefined): string[] {
  if (typeof value !== 'string') return [];
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function gh<T>(path: string): T {
  const out = execFileSync('gh', ['api', '-H', 'Accept: application/vnd.github+json', path], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out) as T;
}

/** Fetches every page of a list endpoint (gh --paginate can stop after the first page). */
function ghAll<T>(path: string): T[] {
  const all: T[] = [];
  const sep = path.includes('?') ? '&' : '?';
  for (let page = 1; page <= 20; page++) {
    const batch = gh<T[]>(`${path}${sep}per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

function repoFromRemote(): string {
  const url = git(['remote', 'get-url', 'origin']);
  const match = url.match(/github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (!match) throw new Error(`Cannot read owner/repo from origin remote: ${url}. Pass --repo.`);
  return `${match[1]}/${match[2]}`;
}

function encodeRef(ref: string): string {
  return ref.split('/').map(encodeURIComponent).join('/');
}

interface PullSummary {
  number: number;
  title: string;
  body: string | null;
  state: string;
  merged_at: string | null;
  updated_at: string;
  user: { login: string } | null;
  head: { ref: string; sha: string; repo: { full_name: string } | null };
}

interface CompareResult {
  ahead_by: number;
  files?: ChangedFile[];
  commits: Array<{
    sha: string;
    author: { login: string } | null;
    commit: {
      message: string;
      author: { name: string } | null;
      committer: { date: string } | null;
    };
  }>;
}

function main(): number {
  const flags = parseFlags(process.argv.slice(2));
  const repo =
    typeof flags.get('repo') === 'string' ? (flags.get('repo') as string) : repoFromRemote();
  const base = typeof flags.get('base') === 'string' ? (flags.get('base') as string) : 'main';
  const days = Number(flags.get('days') ?? 14) || 14;
  const self =
    typeof flags.get('self') === 'string' ? (flags.get('self') as string) : safeCurrentBranch();
  const query = { files: listFlag(flags.get('files')), issues: listFlag(flags.get('issue')) };
  const owner = repo.split('/')[0];
  const now = new Date();

  const items: WorkItem[] = [];

  const openPulls = ghAll<PullSummary>(`repos/${repo}/pulls?state=open`);
  const prHeads = new Set<string>();
  for (const pr of openPulls) {
    prHeads.add(pr.head.ref);
    if (pr.head.ref === self) continue;
    const files = changedPaths(ghAll<ChangedFile>(`repos/${repo}/pulls/${pr.number}/files`));
    items.push({
      kind: 'pr',
      ref: pr.head.ref,
      number: pr.number,
      title: pr.title,
      author: pr.user?.login ?? null,
      lastActivity: pr.updated_at,
      issues: extractIssueIds(pr.title, pr.body, pr.head.ref),
      files,
    });
  }

  const branches = ghAll<{ name: string }>(`repos/${repo}/branches`);
  for (const { name } of branches) {
    if (name === base || name === self || prHeads.has(name)) continue;
    const cmp = gh<CompareResult>(`repos/${repo}/compare/${encodeRef(base)}...${encodeRef(name)}`);
    if (cmp.ahead_by === 0 || cmp.commits.length === 0) continue;
    const latest = cmp.commits[cmp.commits.length - 1];
    const lastActivity = latest.commit.committer?.date ?? null;
    if (!isRecent(lastActivity, now, days)) continue;

    // Up to 10 closed PRs from this branch: one of them must cover the current tip for the
    // branch to count as leftover (commits pushed after a merged PR are new work).
    const closed = gh<ClosedPull[]>(
      `repos/${repo}/pulls?state=closed&head=${encodeURIComponent(`${owner}:${name}`)}&per_page=10`
    );
    const stale = staleReason(closed, latest.sha ?? null);

    items.push({
      kind: 'branch',
      ref: name,
      title: latest.commit.message.split('\n')[0],
      author: latest.author?.login ?? latest.commit.author?.name ?? null,
      lastActivity,
      issues: extractIssueIds(name, ...cmp.commits.map((c) => c.commit.message)),
      files: changedPaths(cmp.files ?? []),
      stale,
    });
  }

  const overlaps = findOverlaps(items, query);
  if (flags.has('json')) {
    console.log(JSON.stringify({ repo, base, days, self, query, items, overlaps }, null, 2));
  } else {
    console.log(renderReport(items, query, overlaps, { days, self }));
  }
  return overlaps.length > 0 ? 1 : 0;
}

function safeCurrentBranch(): string | null {
  try {
    const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
    return branch === 'HEAD' ? null : branch;
  } catch {
    return null;
  }
}

try {
  process.exitCode = main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (/ENOENT/.test(message) && /gh/.test(message)) {
    console.error('check:overlap needs the GitHub CLI (gh), signed in: https://cli.github.com');
  } else {
    console.error('check:overlap failed:', message);
  }
  process.exitCode = 2;
}
