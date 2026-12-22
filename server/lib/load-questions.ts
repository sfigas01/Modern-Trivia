/**
 * Load new, owner-approved questions into the library (STE-333): pure planning logic.
 *
 * The CLI is script/load-questions.ts. Batch files and logs contain answers and stay in the
 * gitignored reports/ folder. Nothing here puts question text or answers into its output.
 */
import { z } from 'zod';

import { insertQuestionSchema } from '../../shared/models/questions';
import { RETIRED_STATUS, type CurrentQuestion, type FieldEdit } from './apply-decisions';
import { normalizeText } from './library-check';
import { auditQuestionQuality } from './question-quality-audit';

export const loadEntrySchema = z
  .object({
    /** Review-table row, e.g. "12". */
    row: z.string().min(1),
    question: insertQuestionSchema.extend({
      // A fixed id makes a rerun skip what is already loaded.
      id: z.string().uuid(),
      question: z.string().min(1),
      answer: z.string().min(1),
      explanation: z.string().min(1),
      tags: z.array(z.string().min(1)).min(1),
      sourceUrl: z.string().url().startsWith('https://'),
      status: z.literal('approved'),
    }),
  })
  .strict();
export type LoadEntry = z.infer<typeof loadEntrySchema>;
export const loadBatchSchema = z.array(loadEntrySchema).min(1);

const FIELDS = [
  'question',
  'answer',
  'acceptableAnswers',
  'explanation',
  'difficulty',
  'category',
  'pillar',
  'tags',
  'sourceUrl',
  'status',
] as const;

/** True when the live question holds exactly what the batch says. */
export function matchesLive(entry: LoadEntry, live: CurrentQuestion | undefined): boolean {
  return (
    !!live &&
    FIELDS.every(
      (f) => JSON.stringify(live[f] ?? null) === JSON.stringify(entry.question[f] ?? null)
    )
  );
}

/** What is left to load. Any problem stops the whole batch before anything is written. */
export function planLoad(
  entries: LoadEntry[],
  live: Map<string, CurrentQuestion>
): { toLoad: LoadEntry[]; alreadyLoaded: number; problems: string[] } {
  const problems: string[] = [];
  const toLoad: LoadEntry[] = [];
  const ids = new Set<string>();
  const rows = new Set<string>();
  const texts = new Map<string, string>();
  Array.from(live.values()).forEach((q) => texts.set(normalizeText(String(q.question)), q.id));

  for (const entry of entries) {
    const { row, question } = entry;
    if (rows.has(row)) problems.push(`${row}: row appears twice`);
    if (ids.has(question.id)) problems.push(`${row}: id appears twice`);
    rows.add(row);
    ids.add(question.id);

    const existing = live.get(question.id);
    if (existing) {
      if (!matchesLive(entry, existing)) problems.push(`${row}: id is in use with other content`);
      continue;
    }
    const key = normalizeText(question.question);
    if (texts.has(key)) problems.push(`${row}: this question text is already in the library`);
    texts.set(key, question.id);
    for (const finding of auditQuestionQuality([question]).findings) {
      if (finding.severity === 'high') problems.push(`${row}: ${finding.rule}`);
    }
    toLoad.push(entry);
  }
  return { toLoad, alreadyLoaded: entries.length - toLoad.length, problems };
}

/** Answer-free summary: no question text either, so it is safe to show anywhere. */
export function describeLoad(entries: LoadEntry[]): string[] {
  return entries.map(
    ({ row, question: q }) =>
      `${row.padEnd(4)} ${q.id.slice(0, 8)}  ${q.difficulty.padEnd(6)}  ${q.category}`
  );
}

/** A log line that `apply:decisions --undo` reads: undoing takes the question out of play. */
export function undoEntry(entry: LoadEntry): FieldEdit {
  return {
    row: entry.row,
    id: entry.question.id,
    field: 'status',
    oldValue: RETIRED_STATUS,
    newValue: 'approved',
  };
}
