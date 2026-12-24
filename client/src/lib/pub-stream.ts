import type { PubActionResponse, PubSnapshot } from '@shared/models/pub';

import { parseResponse, type RoomActionError } from '@/hooks/use-room';

// Reads a pub room's live stream (STE-339). It uses `fetch` because the browser's
// EventSource can't send the player token as a header. The shared screen connects
// the same way with no token.

/** The server sends something at least every 15 s, so this much silence is a drop. */
export const PUB_STREAM_SILENCE_MS = 40_000;
const RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];

// Answers that asking again won't change: a wrong token, no such room, or a room
// that belongs to the other game.
const FINAL_STATUSES = [401, 403, 404, 409];

export function pubRoomUrl(code: string, action: string): string {
  return `/api/rooms/${encodeURIComponent(code)}/pub/${action}`;
}

export function playerTokenHeaders(token: string | null): Record<string, string> {
  return token ? { 'X-Player-Token': token } : {};
}

/** Gets the current state with an ordinary request, for when the stream runs late. */
export async function fetchPubState(
  code: string,
  token: string | null,
  signal: AbortSignal
): Promise<PubSnapshot> {
  const res = await fetch(pubRoomUrl(code, 'state'), {
    credentials: 'include',
    cache: 'no-store',
    headers: playerTokenHeaders(token),
    signal,
  });
  return (await parseResponse<PubActionResponse>(res)).snapshot;
}

/** Takes text as it arrives and returns the snapshots it completes. */
export function createSnapshotParser(): (text: string) => PubSnapshot[] {
  let buffer = '';

  return (text) => {
    buffer = (buffer + text).replace(/\r\n/g, '\n');
    const messages = buffer.split('\n\n');
    buffer = messages.pop() ?? '';

    return messages.flatMap((message) => {
      const lines = message.split('\n');
      if (!lines.some((line) => /^event: ?snapshot$/.test(line))) return [];
      const data = lines
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice('data:'.length))
        .join('\n');
      return [JSON.parse(data) as PubSnapshot];
    });
  };
}

export interface PubStreamOptions {
  code: string;
  /** Null for the shared screen. */
  token: string | null;
  onSnapshot: (snapshot: PubSnapshot) => void;
  /** The connection was lost; another attempt is already planned. */
  onDrop: () => void;
  /** The server turned the phone away for good; the stream has stopped. */
  onRefused: (error: RoomActionError) => void;
}

export interface PubStream {
  /** Replaces the connection now, for example when a phone wakes up. */
  reconnect: () => void;
  close: () => void;
}

export function openPubStream(options: PubStreamOptions): PubStream {
  const { code, token, onSnapshot, onDrop, onRefused } = options;
  let connection: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;

  async function read(current: AbortController): Promise<void> {
    let silenceTimer: ReturnType<typeof setTimeout> | undefined;
    const restartSilenceTimer = () => {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => current.abort(), PUB_STREAM_SILENCE_MS);
    };

    try {
      restartSilenceTimer();
      const res = await fetch(pubRoomUrl(code, 'stream'), {
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'text/event-stream', ...playerTokenHeaders(token) },
        signal: current.signal,
      });
      if (!res.ok) await parseResponse(res);
      if (!res.body) throw new Error('The live stream has no body');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parse = createSnapshotParser();
      while (true) {
        const { done, value } = await reader.read();
        if (done || connection !== current) return;
        restartSilenceTimer();
        for (const snapshot of parse(decoder.decode(value, { stream: true }))) {
          failures = 0;
          onSnapshot(snapshot);
        }
      }
    } finally {
      clearTimeout(silenceTimer);
    }
  }

  function retryDelay(): number {
    const delay = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)];
    // Spread out, so a server restart doesn't bring every phone back at once.
    return delay * (0.75 + Math.random() * 0.5);
  }

  async function connect(): Promise<void> {
    clearTimeout(retryTimer);
    connection?.abort();
    const current = new AbortController();
    connection = current;

    try {
      await read(current);
    } catch (error) {
      const status = (error as Partial<RoomActionError>).status;
      if (connection === current && status !== undefined && FINAL_STATUSES.includes(status)) {
        close();
        onRefused(error as RoomActionError);
        return;
      }
      // Anything else is a dropped connection, handled below.
    }

    // Closed, or already replaced by a newer connection.
    if (connection !== current) return;
    current.abort();
    retryTimer = setTimeout(connect, retryDelay());
    failures += 1;
    // Last, so that closing the stream from here also cancels the retry.
    onDrop();
  }

  function close(): void {
    clearTimeout(retryTimer);
    connection?.abort();
    connection = null;
  }

  void connect();

  return {
    reconnect: () => {
      // Once closed or refused, stay closed.
      if (!connection) return;
      failures = 0;
      void connect();
    },
    close,
  };
}
