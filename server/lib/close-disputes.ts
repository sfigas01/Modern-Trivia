/**
 * Closing reviewed player disputes (STE-349). Pure logic for script/close-disputes.ts.
 *
 * In the app, "resolved" reads as "the owner accepted the answer" and "rejected" as "refused". A
 * dispute closed because its question was reviewed is neither, so its note starts with
 * REVIEW_NOTE_PREFIX and the fair marking eval doesn't count its status as a ruling.
 */
import { z } from 'zod';

export const REVIEW_NOTE_PREFIX = 'Closed after review';

export const closePlanSchema = z
  .array(
    z
      .object({
        id: z.string().min(1),
        status: z.enum(['resolved', 'rejected']),
        /** Shown in the admin page. Never put an answer in it. */
        reason: z.string().min(1).max(500),
      })
      .strict()
  )
  .min(1)
  .refine((plan) => new Set(plan.map((p) => p.id)).size === plan.length, 'An id is listed twice');

export type ClosePlan = z.infer<typeof closePlanSchema>;

export interface DisputeState {
  id: string;
  status: string;
  resolutionNote: string | null;
}

/** One line of the undo log. It holds no question, answer or player text. */
export interface DisputeChange {
  id: string;
  from: { status: string; resolutionNote: string | null };
  to: { status: string; resolutionNote: string | null };
}

const matches = (d: DisputeState | undefined, want: DisputeChange['to']) =>
  d !== undefined && d.status === want.status && d.resolutionNote === want.resolutionNote;

/** Only pending disputes are closed. Anything else a person already ruled on is a problem. */
export function planCloses(
  plan: ClosePlan,
  live: Map<string, DisputeState>
): { changes: DisputeChange[]; alreadyDone: number; problems: string[] } {
  const changes: DisputeChange[] = [];
  const problems: string[] = [];
  let alreadyDone = 0;
  for (const { id, status, reason } of plan) {
    const d = live.get(id);
    const to = { status, resolutionNote: `${REVIEW_NOTE_PREFIX}: ${reason}` };
    if (!d) problems.push(`${id}: not found`);
    else if (matches(d, to)) alreadyDone++;
    else if (d.status !== 'pending') problems.push(`${id}: already ${d.status}`);
    else changes.push({ id, from: { status: d.status, resolutionNote: d.resolutionNote }, to });
  }
  return { changes, alreadyDone, problems };
}

/** Reverses a run, leaving out any dispute someone changed since. */
export function undoCloses(
  applied: DisputeChange[],
  live: Map<string, DisputeState>
): { changes: DisputeChange[]; skipped: string[] } {
  const changes: DisputeChange[] = [];
  const skipped: string[] = [];
  for (const c of applied) {
    if (matches(live.get(c.id), c.to)) changes.push({ id: c.id, from: c.to, to: c.from });
    else skipped.push(c.id);
  }
  return { changes, skipped };
}

/** Checked just before each write, so a ruling made since the plan was read is never overwritten. */
export function stillAsPlanned(change: DisputeChange, live: Map<string, DisputeState>): boolean {
  return matches(live.get(change.id), change.from);
}

export function unverified(changes: DisputeChange[], live: Map<string, DisputeState>): string[] {
  return changes.filter((c) => !matches(live.get(c.id), c.to)).map((c) => c.id);
}
