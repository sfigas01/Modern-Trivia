import type { Response } from 'express';

import { buildPubSnapshot, pubStateSignature, type PubState } from './pub-state';

// Live updates for pub mode as server-sent events (STE-341): responses that stay
// open so the server can push each change. Connections live in this process's
// memory, which relies on production running a single copy of the app.

/** A shared screen needs no token, so their number is limited. */
export const PUB_MAX_SCREENS = 20;
// A connection this far behind has stopped reading. It is dropped to save memory.
const MAX_UNSENT_BYTES = 1_000_000;
const CLOSE_TIMEOUT_MS = 1_000;
// Safari can hold back a small message until more data arrives (STE-345), which
// showed questions on iPhones long after other screens. So a comment, which viewers
// ignore, follows each snapshot to push it out.
const FLUSH_DELAYS_MS = [100, 400, 1_000];
const FLUSH_TEXT = `: ${' '.repeat(1_024)}\n\n`;

interface Stream {
  res: Response;
  roomId: string;
  // Null for a shared screen.
  playerId: string | null;
  sentSignature: string | null;
  flushTimers: NodeJS.Timeout[];
}

export class PubStreams {
  private readonly streams = new Set<Stream>();
  private closing = false;

  get isClosing(): boolean {
    return this.closing;
  }

  /** Starts a stream. It gets its first snapshot from the next `send`. */
  open(res: Response, roomId: string, playerId: string | null, onClose: () => void): void {
    const stream: Stream = { res, roomId, playerId, sentSignature: null, flushTimers: [] };
    this.streams.add(stream);
    res.on('close', () => {
      this.streams.delete(stream);
      stream.flushTimers.forEach(clearTimeout);
      onClose();
    });
    // A write to a phone that has gone fails; 'close' then follows.
    res.on('error', () => {});
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      // Stops browsers from holding the first bytes back to guess the type.
      'X-Content-Type-Options': 'nosniff',
      // Lets the socket close with the stream, so shutdown doesn't wait for it.
      Connection: 'close',
    });
    res.flushHeaders();
  }

  /** A player may have two streams for a moment, when a phone reconnects. */
  readonly hasPlayer = (playerId: string): boolean => {
    return Array.from(this.streams).some((stream) => stream.playerId === playerId);
  };

  playerIds(): string[] {
    const ids = Array.from(this.streams, (stream) => stream.playerId);
    return Array.from(new Set(ids.filter((id): id is string => id !== null)));
  }

  roomIds(): string[] {
    return Array.from(new Set(Array.from(this.streams, (stream) => stream.roomId)));
  }

  screenCount(roomId: string): number {
    return this.inRoom(roomId).filter((stream) => stream.playerId === null).length;
  }

  /** Sends each viewer in the room their own view, unless they already have it. */
  send(state: PubState, now: Date): void {
    const signature = pubStateSignature(state, this.hasPlayer, now);
    const memberIds = new Set(state.members.map((member) => member.id));
    for (const stream of this.inRoom(state.room.id)) {
      if (stream.playerId !== null && !memberIds.has(stream.playerId)) {
        // Removed by the host. Reconnecting gets a 401.
        stream.res.end();
        continue;
      }
      if (stream.sentSignature === signature) continue;
      const snapshot = buildPubSnapshot(state, stream.playerId, this.hasPlayer, now);
      this.write(stream, `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
      stream.sentSignature = signature;
      this.flushSoon(stream);
    }
  }

  ping(): void {
    for (const stream of Array.from(this.streams)) this.write(stream, ': ping\n\n');
  }

  closeRoom(roomId: string): void {
    for (const stream of this.inRoom(roomId)) stream.res.end();
  }

  /** Closes every stream, cutting off any that don't finish quickly. */
  async close(): Promise<void> {
    this.closing = true;
    await Promise.all(
      Array.from(this.streams, ({ res }) => {
        return new Promise<void>((resolve) => {
          const timer = setTimeout(() => res.destroy(), CLOSE_TIMEOUT_MS);
          res.on('close', () => {
            clearTimeout(timer);
            resolve();
          });
          res.end();
        });
      })
    );
  }

  private inRoom(roomId: string): Stream[] {
    return Array.from(this.streams).filter((stream) => stream.roomId === roomId);
  }

  private flushSoon(stream: Stream): void {
    // A newer snapshot has already pushed out the one before it.
    stream.flushTimers.forEach(clearTimeout);
    stream.flushTimers = FLUSH_DELAYS_MS.map((delayMs) =>
      setTimeout(() => this.write(stream, FLUSH_TEXT), delayMs)
    );
  }

  private write({ res }: Stream, text: string): void {
    if (res.writableEnded || res.destroyed) return;
    if (res.writableLength > MAX_UNSENT_BYTES) res.destroy();
    else res.write(text);
  }
}
