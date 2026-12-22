import { describe, expect, it } from 'vitest';
import {
  changedPaths,
  extractIssueIds,
  findOverlaps,
  isRecent,
  normalizePath,
  pathMatches,
  renderReport,
  staleReason,
  type WorkItem,
} from './overlap-check';

function item(overrides: Partial<WorkItem>): WorkItem {
  return {
    kind: 'branch',
    ref: 'claude/some-branch',
    title: 'wip',
    author: 'claude',
    lastActivity: '2026-12-20T10:00:00Z',
    issues: [],
    files: [],
    ...overrides,
  };
}

describe('extractIssueIds', () => {
  it('finds IDs in any case, upper-cases and de-duplicates them', () => {
    expect(
      extractIssueIds(
        'fix(api): thing [STE-329]',
        'codex/ste-303-qa-first',
        'refs STE-329 and ste-12'
      )
    ).toEqual(['STE-329', 'STE-303', 'STE-12']);
  });

  it('ignores null, empty and look-alike text', () => {
    expect(extractIssueIds(null, undefined, '', 'TASTE-12 STE- STE12')).toEqual([]);
  });
});

describe('normalizePath and pathMatches', () => {
  it('strips leading ./ and / and trailing /', () => {
    expect(normalizePath('./client/src/pages/')).toBe('client/src/pages');
    expect(normalizePath('/server\\routes.ts')).toBe('server/routes.ts');
  });

  it('matches the same file or a file inside a planned directory', () => {
    expect(pathMatches('server/routes.ts', 'server/routes.ts')).toBe(true);
    expect(pathMatches('client/src/pages/', 'client/src/pages/home.tsx')).toBe(true);
  });

  it('does not match a sibling that only shares a prefix, or an empty path', () => {
    expect(pathMatches('server/routes', 'server/routes.ts')).toBe(false);
    expect(pathMatches('', 'server/routes.ts')).toBe(false);
  });
});

describe('isRecent', () => {
  const now = new Date('2026-12-22T00:00:00Z');

  it('keeps activity inside the window and drops older activity', () => {
    expect(isRecent('2026-12-10T00:00:00Z', now, 14)).toBe(true);
    expect(isRecent('2026-11-15T00:00:00Z', now, 14)).toBe(false);
  });

  it('treats a missing or unreadable date as recent, so work is never hidden', () => {
    expect(isRecent(null, now, 14)).toBe(true);
    expect(isRecent('not a date', now, 14)).toBe(true);
  });
});

describe('findOverlaps', () => {
  const items = [
    item({
      kind: 'pr',
      number: 12,
      ref: 'feature/a',
      files: ['server/routes.ts', 'shared/schema.ts'],
    }),
    item({ ref: 'claude/b', issues: ['STE-50'], files: ['client/src/pages/home.tsx'] }),
    item({ ref: 'old', files: ['server/routes.ts'], stale: 'PR #3 merged' }),
  ];

  it('reports shared files and shared issue IDs', () => {
    const overlaps = findOverlaps(items, { files: ['server/routes.ts'], issues: ['ste-50'] });
    expect(overlaps.map((o) => o.item.ref)).toEqual(['feature/a', 'claude/b']);
    expect(overlaps[0].files).toEqual(['server/routes.ts']);
    expect(overlaps[1].issues).toEqual(['STE-50']);
  });

  it('matches files inside a planned directory', () => {
    const overlaps = findOverlaps(items, { files: ['client/src/pages'], issues: [] });
    expect(overlaps.map((o) => o.item.ref)).toEqual(['claude/b']);
  });

  it('skips leftover branches whose PR already merged or closed', () => {
    const overlaps = findOverlaps(items, { files: ['server/routes.ts'], issues: [] });
    expect(overlaps.map((o) => o.item.ref)).not.toContain('old');
  });

  it('finds nothing for an empty query', () => {
    expect(findOverlaps(items, { files: [], issues: [] })).toEqual([]);
  });
});

describe('renderReport', () => {
  const items = [
    item({
      kind: 'pr',
      number: 7,
      ref: 'feature/a',
      title: 'feat: a [STE-9]',
      issues: ['STE-9'],
      files: ['a.ts'],
    }),
    item({ ref: 'leftover', stale: 'PR #2 merged' }),
  ];

  it('leads with the overlap warning and names the shared file', () => {
    const query = { files: ['a.ts'], issues: [] };
    const report = renderReport(items, query, findOverlaps(items, query), {
      days: 14,
      self: 'mine',
    });
    expect(report.split('\n')[0]).toBe(
      'OVERLAP FOUND (1). Stop and tell the owner before starting.'
    );
    expect(report).toContain('same file: a.ts');
    expect(report).toContain('excluding mine');
    expect(report).toContain('- leftover (PR #2 merged)');
  });

  it('says so when a query finds no overlap', () => {
    const query = { files: ['b.ts'], issues: [] };
    const report = renderReport(items, query, [], { days: 14 });
    expect(report.split('\n')[0]).toBe(
      'No overlap found with open PRs or recently pushed branches.'
    );
  });

  it('explains how to query when none was given', () => {
    const report = renderReport(items, { files: [], issues: [] }, [], { days: 14 });
    expect(report).toContain('Pass --files <paths> and/or --issue STE-XX');
    expect(report).toContain('Active work: 1');
  });
});

describe('changedPaths', () => {
  it('keeps both sides of a rename, so the old path still overlaps', () => {
    const paths = changedPaths([
      { filename: 'server/new.ts', previous_filename: 'server/old.ts' },
      { filename: 'shared/schema.ts' },
    ]);
    expect(paths).toEqual(['server/new.ts', 'server/old.ts', 'shared/schema.ts']);
    const overlaps = findOverlaps([item({ files: paths })], {
      files: ['server/old.ts'],
      issues: [],
    });
    expect(overlaps).toHaveLength(1);
  });
});

describe('staleReason', () => {
  const merged = { number: 41, merged_at: '2026-12-01T00:00:00Z', head: { sha: 'aaa' } };
  const closed = { number: 42, merged_at: null, head: { sha: 'bbb' } };

  it('marks the branch leftover only when a closed PR covers its current tip', () => {
    expect(staleReason([merged], 'aaa')).toBe('PR #41 merged');
    expect(staleReason([merged, closed], 'bbb')).toBe('PR #42 closed');
  });

  it('keeps the branch active when commits were pushed after the old PR', () => {
    expect(staleReason([merged], 'ccc')).toBeUndefined();
  });

  it('keeps the branch active when there is no closed PR or no tip', () => {
    expect(staleReason([], 'aaa')).toBeUndefined();
    expect(staleReason([merged], null)).toBeUndefined();
  });
});
