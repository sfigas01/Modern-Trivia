import { and, eq, gt, inArray, isNotNull } from 'drizzle-orm';

import { pubGames } from '@shared/models/pub';
import { roomPlayers, rooms } from '@shared/schema';

import { db } from '../db';
import { pubStepEndsAt } from './pub-engine';
import { duePubStep, loadPubState, pubClockState, savePubClock, type PubState } from './pub-state';
import { PubStreams } from './pub-stream';

// Runs pub games (STE-341). Deadlines are saved in the database and timers here
// only say when to look, so a restarted server carries on and two copies firing
// at once are harmless: the second finds that the step has already changed.

// Finds games this process has no timer for (after a restart, or started by the
// outgoing copy during a deploy) and phones that didn't come back.
const SWEEP_INTERVAL_MS = 5_000;
const HEARTBEAT_INTERVAL_MS = 15_000;

export class PubClock {
  readonly streams = new PubStreams();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly running = new Map<string, Promise<PubState | null>>();
  private readonly queued = new Map<string, Promise<PubState | null>>();
  private readonly intervals: NodeJS.Timeout[] = [];
  private sweeping: Promise<void> | null = null;
  private stopped = false;

  start(): void {
    this.intervals.push(
      setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS),
      setInterval(() => void this.heartbeat(), HEARTBEAT_INTERVAL_MS)
    );
    void this.sweep();
  }

  /** Closes every stream and stops moving games on. */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const interval of this.intervals) clearInterval(interval);
    for (const timer of Array.from(this.timers.values())) clearTimeout(timer);
    this.timers.clear();
    // Players count as connected for a while after this, so that the next copy of
    // the app waits for them.
    await this.markSeen(this.streams.playerIds());
    await this.streams.close();
    await this.sweeping;
    await Promise.allSettled(
      [this.running, this.queued].flatMap((updates) => Array.from(updates.values()))
    );
  }

  /**
   * Call after anything changes in a room. Moves the game on if it is due, sets the
   * timer for the next step and sends the new state to everyone watching. Returns
   * that state, or null if the room is gone.
   *
   * Each room runs one update at a time, so states are sent in order. Calls that
   * arrive meanwhile share one further update, so 20 answers at once are cheap.
   */
  update(roomId: string): Promise<PubState | null> {
    const waiting = this.queued.get(roomId);
    if (waiting) return waiting;

    const previous = this.running.get(roomId) ?? Promise.resolve(null);
    const next: Promise<PubState | null> = previous
      .catch(() => null)
      .then(() => {
        this.queued.delete(roomId);
        this.running.set(roomId, next);
        return this.runUpdate(roomId);
      })
      .finally(() => {
        if (this.running.get(roomId) === next) this.running.delete(roomId);
      });
    this.queued.set(roomId, next);
    return next;
  }

  /** `update` for callers that don't wait. The sweep retries whatever fails. */
  async updateInBackground(roomId: string): Promise<void> {
    try {
      await this.update(roomId);
    } catch (error) {
      console.error('Error updating pub game:', error);
    }
  }

  /** Records that players were connected just now. */
  async markSeen(playerIds: string[]): Promise<void> {
    if (playerIds.length === 0) return;
    try {
      await db
        .update(roomPlayers)
        .set({ lastSeenAt: new Date() })
        .where(inArray(roomPlayers.id, playerIds));
    } catch (error) {
      console.error('Error saving pub player presence:', error);
    }
  }

  private async runUpdate(roomId: string): Promise<PubState | null> {
    let state = await readPubState(roomId);
    if (state && !this.stopped && duePubStep(state, this.streams.hasPlayer, new Date())) {
      await this.advanceIfDue(roomId);
      state = await readPubState(roomId);
    }
    if (!state || state.room.expiresAt <= new Date()) {
      this.setTimer(roomId, null);
      this.streams.closeRoom(roomId);
      return null;
    }

    this.setTimer(roomId, pubStepEndsAt(pubClockState(state)));
    this.streams.send(state, new Date());
    return state;
  }

  /** Decides again under the room's lock, in case the game has just moved on. */
  private async advanceIfDue(roomId: string): Promise<void> {
    await db.transaction(async (tx) => {
      await tx.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, roomId)).for('update');
      const state = await loadPubState(tx, roomId);
      const next = state && duePubStep(state, this.streams.hasPlayer, new Date());
      if (next) await savePubClock(tx, roomId, next);
    });
  }

  private setTimer(roomId: string, endsAt: Date | null): void {
    clearTimeout(this.timers.get(roomId));
    this.timers.delete(roomId);
    if (!endsAt || this.stopped) return;
    // At least 1 ms: a timer can fire slightly early, and then has to wait again.
    const delayMs = Math.max(endsAt.getTime() - Date.now(), 1);
    this.timers.set(
      roomId,
      setTimeout(() => void this.updateInBackground(roomId), delayMs)
    );
  }

  private sweep(): Promise<void> {
    // A slow sweep is not overtaken by the next one.
    this.sweeping ??= this.runSweep().finally(() => {
      this.sweeping = null;
    });
    return this.sweeping;
  }

  private async runSweep(): Promise<void> {
    try {
      const games = await db
        .select({ roomId: pubGames.roomId })
        .from(pubGames)
        .innerJoin(rooms, eq(rooms.id, pubGames.roomId))
        .where(and(isNotNull(pubGames.stepDeadlineAt), gt(rooms.expiresAt, new Date())));
      const roomIds = new Set([...games.map((game) => game.roomId), ...this.streams.roomIds()]);
      await Promise.all(Array.from(roomIds, (roomId) => this.updateInBackground(roomId)));
    } catch (error) {
      console.error('Error looking for running pub games:', error);
    }
  }

  private async heartbeat(): Promise<void> {
    this.streams.ping();
    await this.markSeen(this.streams.playerIds());
  }
}

/** Reads a game as it was at one moment, without waiting for or holding a lock. */
function readPubState(roomId: string): Promise<PubState | null> {
  return db.transaction((tx) => loadPubState(tx, roomId), {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  });
}
