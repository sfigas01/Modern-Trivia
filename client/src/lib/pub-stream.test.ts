import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fakeStream, sampleSnapshot } from '@/components/pub/pub-fixtures';
import { createSnapshotParser, openPubStream, PUB_STREAM_SILENCE_MS } from './pub-stream';

const LOBBY = sampleSnapshot('LOBBY');

function refusal(status: number) {
  return new Response(JSON.stringify({ message: `Refused ${status}` }), { status });
}

describe('createSnapshotParser', () => {
  const message = `event: snapshot\ndata: ${JSON.stringify(LOBBY)}\n\n`;

  it('joins a message that arrives in pieces', () => {
    const parse = createSnapshotParser();
    expect(parse(message.slice(0, 30))).toEqual([]);
    expect(parse(message.slice(30, -1))).toEqual([]);
    expect(parse(message.slice(-1))).toEqual([LOBBY]);
  });

  it('returns every message in one piece and ignores pings and other events', () => {
    const parse = createSnapshotParser();
    expect(parse(`: ping\n\n${message}event: other\ndata: {}\n\n${message}`)).toEqual([
      LOBBY,
      LOBBY,
    ]);
  });

  it('accepts Windows line endings split across pieces', () => {
    const parse = createSnapshotParser();
    const windows = message.replace(/\n/g, '\r\n');
    expect(parse(windows.slice(0, -1))).toEqual([]);
    expect(parse(windows.slice(-1))).toEqual([LOBBY]);
  });
});

describe('openPubStream', () => {
  let streams: ReturnType<typeof fakeStream>[];
  const fetchMock = vi.fn();
  const onSnapshot = vi.fn();
  const onDrop = vi.fn();
  const onRefused = vi.fn();

  function open(token: string | null = 'secret') {
    return openPubStream({ code: 'K7MPX', token, onSnapshot, onDrop, onRefused });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    streams = [];
    for (const mock of [fetchMock, onSnapshot, onDrop, onRefused]) mock.mockReset();
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const stream = fakeStream(init.signal);
      streams.push(stream);
      return stream.response;
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends the player token as a header and passes snapshots on', async () => {
    const stream = open();
    await vi.advanceTimersByTimeAsync(0);
    streams[0].send(LOBBY);
    await vi.advanceTimersByTimeAsync(0);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/rooms/K7MPX/pub/stream');
    expect(init.headers).toMatchObject({ 'X-Player-Token': 'secret' });
    expect(onSnapshot).toHaveBeenCalledExactlyOnceWith(LOBBY);
    stream.close();
  });

  it('connects without a token for the shared screen', async () => {
    const stream = open(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty('X-Player-Token');
    stream.close();
  });

  it('reconnects after a drop, waiting longer after each failure', async () => {
    const stream = open();
    await vi.advanceTimersByTimeAsync(0);
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    streams[0].drop();
    await vi.advanceTimersByTimeAsync(0);
    expect(onDrop).toHaveBeenCalledTimes(1);

    for (const [index, delay] of [500, 1_000, 2_000, 4_000, 8_000, 8_000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(fetchMock).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(index + 2);
    }
    stream.close();
  });

  it('treats 40 s of silence as a drop, and a ping as a sign of life', async () => {
    const stream = open();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(PUB_STREAM_SILENCE_MS - 1);
    streams[0].write(': ping\n\n');
    await vi.advanceTimersByTimeAsync(PUB_STREAM_SILENCE_MS - 1);
    expect(onDrop).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onDrop).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(streams).toHaveLength(2);
    stream.close();
  });

  it.each([401, 403, 404, 409])('stops for good on a %i', async (status) => {
    fetchMock.mockResolvedValue(refusal(status));
    const stream = open();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(onRefused).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status, message: `Refused ${status}` })
    );
    stream.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it.each([429, 500, 503])('keeps trying after a %i', async (status) => {
    fetchMock.mockResolvedValueOnce(refusal(status));
    const stream = open();
    await vi.advanceTimersByTimeAsync(500);
    expect(onRefused).not.toHaveBeenCalled();
    expect(streams).toHaveLength(1);
    stream.close();
  });

  it('replaces the connection on request without reporting a drop', async () => {
    const stream = open();
    await vi.advanceTimersByTimeAsync(0);
    stream.reconnect();
    await vi.advanceTimersByTimeAsync(0);

    expect(streams).toHaveLength(2);
    expect(streams[0].signal?.aborted).toBe(true);
    expect(onDrop).not.toHaveBeenCalled();
    stream.close();
  });

  it('stops when closed', async () => {
    const stream = open();
    await vi.advanceTimersByTimeAsync(0);
    stream.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('stays stopped when closed as soon as a drop is reported', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const stream = open();
    onDrop.mockImplementation(() => stream.close());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
