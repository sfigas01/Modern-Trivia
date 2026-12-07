/**
 * Apply the owner's library-review decisions (STE-319): pure planning logic.
 *
 * A plan lists, per question, the field values the owner approved. This module turns a plan plus
 * the questions as they are now into individual field edits, each with its old value so it can be
 * undone. It never deletes: retiring a question sets `status` to `rejected`, which keeps it out of
 * games (GET /api/questions serves only `approved`) and can be reversed.
 *
 * The CLI is script/apply-decisions.ts. Plans and logs contain answers and stay in the gitignored
 * reports/ folder.
 */
import { z } from 'zod';

/** Fields a plan may change. Anything else is refused. */
export const PLAN_FIELDS = [
  'question',
  'answer',
  'acceptableAnswers',
  'explanation',
  'sourceUrl',
  'sourceName',
  'status',
] as const;
export type PlanField = (typeof PLAN_FIELDS)[number];

/** Retiring is the only status change a plan may make. */
export const RETIRED_STATUS = 'rejected';

export const planEntrySchema = z
  .object({
    /** Review-table row, e.g. "B12". */
    row: z.string().min(1),
    /** Full question id. */
    id: z.string().min(1),
    /** Short, answer-free reason, e.g. "retire: duplicate". */
    reason: z.string().min(1).max(200),
    changes: z
      .object({
        question: z.string().min(1).optional(),
        answer: z.string().min(1).optional(),
        // An empty list is valid: it removes every alias, and the canonical answer still counts.
        acceptableAnswers: z.array(z.string().min(1)).optional(),
        explanation: z.string().min(1).optional(),
        sourceUrl: z.string().url().startsWith('https://').optional(),
        sourceName: z.string().min(1).optional(),
        status: z.literal(RETIRED_STATUS).optional(),
      })
      .strict()
      .refine((c) => Object.keys(c).length > 0, 'A plan entry must change at least one field'),
  })
  .strict();
export type PlanEntry = z.infer<typeof planEntrySchema>;
export const planSchema = z.array(planEntrySchema).min(1);

export interface CurrentQuestion {
  id: string;
  status: string;
  [field: string]: unknown;
}

export interface FieldEdit {
  row: string;
  id: string;
  field: PlanField;
  oldValue: unknown;
  newValue: unknown;
}

export interface QuestionEdits {
  row: string;
  id: string;
  reason: string;
  /** Status goes last, so a retired question is fully edited before it leaves play. */
  edits: FieldEdit[];
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Compares a plan with the live questions. Values that already match are skipped, so a rerun
 * after a partial apply only sends what is left. Problems (unknown ids, duplicate rows, a question
 * in two entries) stop the whole run before anything is written.
 */
export function planEdits(
  plan: PlanEntry[],
  current: Map<string, CurrentQuestion>
): { questions: QuestionEdits[]; problems: string[] } {
  const problems: string[] = [];
  const seenIds = new Set<string>();
  const seenRows = new Set<string>();
  const questions: QuestionEdits[] = [];
  for (const entry of plan) {
    if (seenIds.has(entry.id)) problems.push(`${entry.row}: question ${entry.id} appears twice`);
    if (seenRows.has(entry.row + '|' + entry.id)) problems.push(`${entry.row}: duplicate entry`);
    seenIds.add(entry.id);
    seenRows.add(entry.row + '|' + entry.id);
    const live = current.get(entry.id);
    if (!live) {
      problems.push(`${entry.row}: question ${entry.id} not found`);
      continue;
    }
    const fields = (Object.keys(entry.changes) as PlanField[]).sort(
      (a, b) => Number(a === 'status') - Number(b === 'status')
    );
    const edits: FieldEdit[] = [];
    for (const field of fields) {
      const newValue = entry.changes[field];
      if (sameValue(live[field], newValue)) continue;
      edits.push({ row: entry.row, id: entry.id, field, oldValue: live[field] ?? null, newValue });
    }
    if (edits.length > 0)
      questions.push({ row: entry.row, id: entry.id, reason: entry.reason, edits });
  }
  return { questions, problems };
}

/** The edits that reverse an applied run, newest first. */
export function buildUndo(applied: FieldEdit[]): FieldEdit[] {
  return [...applied].reverse().map((e) => ({ ...e, oldValue: e.newValue, newValue: e.oldValue }));
}

/** Splits work into a small first batch, then regular batches. */
export function toBatches<T>(items: T[], firstSize: number, size: number): T[][] {
  if (!Number.isInteger(firstSize) || firstSize < 0) {
    throw new Error('The first batch size must be a whole number, 0 or more.');
  }
  if (!Number.isInteger(size) || size < 1) {
    throw new Error('The batch size must be a whole number, 1 or more.');
  }
  const out: T[][] = [];
  let i = 0;
  if (firstSize > 0 && items.length > 0) {
    out.push(items.slice(0, firstSize));
    i = firstSize;
  }
  for (; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Answer-free summary: rows, reasons and the names of the fields that change. */
export function describePlan(questions: QuestionEdits[]): string[] {
  return questions.map((q) => {
    const retire = q.edits.some((e) => e.field === 'status');
    const fields = q.edits.filter((e) => e.field !== 'status').map((e) => e.field);
    const parts = [retire ? 'retire' : '', fields.length ? `edit ${fields.join(', ')}` : '']
      .filter(Boolean)
      .join(' + ');
    return `${q.row.padEnd(4)} ${q.id.slice(0, 8)}  ${parts}  (${q.reason})`;
  });
}

/** True when every planned field now holds its new value. */
export function verifyApplied(q: QuestionEdits, live: CurrentQuestion | undefined): boolean {
  return !!live && q.edits.every((e) => sameValue(live[e.field], e.newValue));
}
