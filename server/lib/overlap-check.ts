/**
 * Overlap check (STE-332): pure helpers behind `npm run check:overlap`.
 *
 * Several agents and Claude Code projects work on this repo at once and cannot see each other's
 * sessions. Before starting work, an agent lists the work already in flight on GitHub (open PRs and
 * recently pushed branches) and checks whether any of it touches the files or the Linear issue it
 * is about to work on. GitHub access lives in script/check-overlap.ts; everything here is pure so
 * it can be tested.
 */

export type WorkKind = 'pr' | 'branch';

export interface WorkItem {
  kind: WorkKind;
  /** Branch name (the PR's head branch for a PR). */
  ref: string;
  /** PR number, for kind 'pr'. */
  number?: number;
  /** PR title, or the latest commit's first line for a branch. */
  title: string;
  author: string | null;
  /** ISO timestamp of the latest activity: PR update or latest commit. */
  lastActivity: string | null;
  /** Linear issue IDs found in the title, branch name and commit messages. */
  issues: string[];
  /** Files changed relative to the base branch. */
  files: string[];
  /** Set when the branch's PR is already merged or closed, so the branch is likely leftover. */
  stale?: string;
}

export interface OverlapQuery {
  /** Files or directories the agent plans to touch. */
  files: string[];
  /** Linear issue IDs the agent plans to work on. */
  issues: string[];
}

export interface Overlap {
  item: WorkItem;
  /** Changed files in the item that match a planned path. */
  files: string[];
  /** Issue IDs the item shares with the query. */
  issues: string[];
}

const ISSUE_ID = /\bSTE-(\d+)\b/gi;

/** Linear issue IDs (STE-123) in any text, upper-cased, unique, in first-seen order. */
export function extractIssueIds(...texts: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const match of Array.from(text.matchAll(ISSUE_ID))) {
      seen.add(`STE-${match[1]}`);
    }
  }
  return Array.from(seen);
}

/** A changed file as GitHub reports it; a rename also carries its old path. */
export interface ChangedFile {
  filename: string;
  previous_filename?: string;
}

/** Every path a change touches: both sides of a rename count, so either path overlaps. */
export function changedPaths(files: ChangedFile[]): string[] {
  const paths = new Set<string>();
  for (const f of files) {
    paths.add(f.filename);
    if (f.previous_filename) paths.add(f.previous_filename);
  }
  return Array.from(paths);
}

/** A closed or merged PR from the same branch, as GitHub reports it. */
export interface ClosedPull {
  number: number;
  merged_at: string | null;
  head: { sha: string };
}

/**
 * Why a branch is leftover, or undefined when it isn't. A closed or merged PR only proves the
 * branch is leftover when it covers the branch's current tip; commits pushed after that PR are
 * new work and must still be checked.
 */
export function staleReason(closed: ClosedPull[], tipSha: string | null): string | undefined {
  if (!tipSha) return undefined;
  const covering = closed.find((pr) => pr.head.sha === tipSha);
  if (!covering) return undefined;
  return `PR #${covering.number} ${covering.merged_at ? 'merged' : 'closed'}`;
}

/** Repo-relative path with no leading "./" or "/" and no trailing "/". */
export function normalizePath(p: string): string {
  return p
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

/** True when a changed file is the planned path, or sits inside it (a planned directory). */
export function pathMatches(planned: string, changed: string): boolean {
  const p = normalizePath(planned);
  const c = normalizePath(changed);
  if (!p) return false;
  return c === p || c.startsWith(`${p}/`);
}

/** True when an ISO timestamp is within `days` of `now`. A missing timestamp counts as recent. */
export function isRecent(iso: string | null, now: Date, days: number): boolean {
  if (!iso) return true;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return true;
  return now.getTime() - t <= days * 24 * 60 * 60 * 1000;
}

/** Work items that share a file (or directory) or an issue ID with the query. Stale items are skipped. */
export function findOverlaps(items: WorkItem[], query: OverlapQuery): Overlap[] {
  const planned = query.files.map(normalizePath).filter(Boolean);
  const wantedIssues = new Set(query.issues.map((id) => id.toUpperCase()));
  const overlaps: Overlap[] = [];

  for (const item of items) {
    if (item.stale) continue;
    const files = item.files.filter((changed) => planned.some((p) => pathMatches(p, changed)));
    const issues = item.issues.filter((id) => wantedIssues.has(id));
    if (files.length > 0 || issues.length > 0) {
      overlaps.push({ item, files, issues });
    }
  }
  return overlaps;
}

function label(item: WorkItem): string {
  return item.kind === 'pr' ? `PR #${item.number} (${item.ref})` : `branch ${item.ref}`;
}

function describe(item: WorkItem): string {
  const parts = [
    label(item),
    item.author ? `by ${item.author}` : null,
    item.lastActivity ? `last activity ${item.lastActivity.slice(0, 10)}` : null,
    item.issues.length ? `issues ${item.issues.join(', ')}` : 'no issue ID',
    `${item.files.length} file${item.files.length === 1 ? '' : 's'}`,
  ].filter(Boolean);
  return parts.join(' · ');
}

/** Plain-text report: overlaps first (when a query was given), then all active work. */
export function renderReport(
  items: WorkItem[],
  query: OverlapQuery,
  overlaps: Overlap[],
  options: { days: number; self?: string | null }
): string {
  const lines: string[] = [];
  const hasQuery = query.files.length > 0 || query.issues.length > 0;
  const active = items.filter((i) => !i.stale);
  const stale = items.filter((i) => i.stale);

  if (hasQuery) {
    if (overlaps.length === 0) {
      lines.push('No overlap found with open PRs or recently pushed branches.');
    } else {
      lines.push(`OVERLAP FOUND (${overlaps.length}). Stop and tell the owner before starting.`);
      for (const o of overlaps) {
        lines.push(`- ${describe(o.item)}`);
        if (o.item.title) lines.push(`    ${o.item.title}`);
        if (o.issues.length) lines.push(`    same issue: ${o.issues.join(', ')}`);
        for (const f of o.files) lines.push(`    same file: ${f}`);
      }
    }
    lines.push('');
  }

  lines.push(
    `Active work: ${active.length} (open PRs, and branches with commits not on main pushed in the last ${options.days} days${options.self ? `, excluding ${options.self}` : ''})`
  );
  for (const item of active) {
    lines.push(`- ${describe(item)}`);
    if (item.title) lines.push(`    ${item.title}`);
  }
  if (stale.length) {
    lines.push('');
    lines.push(
      `Leftover branches whose PR is already merged or closed (not checked): ${stale.length}`
    );
    for (const item of stale) lines.push(`- ${item.ref} (${item.stale})`);
  }
  if (!hasQuery) {
    lines.push('');
    lines.push('Pass --files <paths> and/or --issue STE-XX to check for overlap.');
  }
  return lines.join('\n');
}
