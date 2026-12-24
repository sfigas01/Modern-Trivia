import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PubSnapshot } from '@shared/models/pub';

import { fakeStream, sampleSnapshot } from '@/components/pub/pub-fixtures';
import PubScreen from './PubScreen';

let codeInAddress = 'K7MPX';
vi.mock('wouter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wouter')>()),
  useParams: () => ({ code: codeInAddress }),
}));

const AS_SCREEN = { viewer: null };

let streams: ReturnType<typeof fakeStream>[];
let refusal: Response | null;
const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  // Checks for a late stream are covered in PubRoom.test.tsx.
  if (url.endsWith('/state')) return new Promise<Response>(() => {});
  if (refusal) return refusal;
  const stream = fakeStream(init.signal);
  streams.push(stream);
  return stream.response;
});

async function settle(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

async function send(snapshot: PubSnapshot) {
  streams[streams.length - 1].send(snapshot);
  await settle();
}

async function open(step?: PubSnapshot['step'], overrides: Record<string, unknown> = {}) {
  render(<PubScreen />);
  await settle();
  if (step) await send(sampleSnapshot(step, { ...AS_SCREEN, ...overrides }));
}

beforeEach(() => {
  vi.useFakeTimers();
  codeInAddress = 'K7MPX';
  streams = [];
  refusal = null;
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('each step', () => {
  it('lobby: shows the QR code, room code and who has joined', async () => {
    await open('LOBBY');
    expect(screen.getByTitle('Scan to join room K7MPX')).toBeInTheDocument();
    expect(screen.getByText('K7MPX')).toBeInTheDocument();
    expect(screen.getByText('Players (3/20)')).toBeInTheDocument();
    expect(screen.getByText('Olu')).toBeInTheDocument();
  });

  it('get ready: shows the question with time to read it', async () => {
    await open('GET_READY');
    expect(screen.getByText('History & Geography')).toBeInTheDocument();
    expect(screen.getByText('Up to 200 points')).toBeInTheDocument();
    expect(screen.getByTestId('text-pub-countdown')).toHaveTextContent('Answer in 10');
    expect(screen.getByText('Example question?')).toBeInTheDocument();
    expect(screen.queryByTestId('pub-screen-answered')).toBeNull();
  });

  it('question: shows the time left and how many have answered', async () => {
    await open('QUESTION', { lockedIn: null });
    expect(screen.getByText('Question 7 of 20')).toBeInTheDocument();
    expect(screen.getByText('Example question?')).toBeInTheDocument();
    expect(screen.getByTestId('text-pub-countdown')).toHaveTextContent('18 seconds left');
    expect(screen.getByTestId('pub-screen-answered')).toHaveTextContent('1 of 3 have answered');
  });

  it('reveal: shows the answer, explanation and top players', async () => {
    await open('REVEAL', { myResult: null, myStanding: null });
    expect(screen.getByText('Sample answer')).toBeInTheDocument();
    expect(screen.getByText('Sample explanation.')).toBeInTheDocument();
    expect(screen.getByText('1 of 3 got it right')).toBeInTheDocument();
    expect(screen.getByTestId('pub-correct-players')).toHaveTextContent('Olu');
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.getByText('1,120')).toBeInTheDocument();
  });

  it('leaderboard: shows the top players and how many questions are left', async () => {
    await open('LEADERBOARD', { myStanding: null });
    expect(screen.getByText('Olu')).toBeInTheDocument();
    expect(screen.getByText('13 questions to go')).toBeInTheDocument();
  });

  it('final results: shows the winner and everyone’s place', async () => {
    await open('FINAL_RESULTS', { myStanding: null });
    expect(screen.getByTestId('pub-winner')).toHaveTextContent('Winner: Olu');
    expect(screen.getByText('Hana')).toBeInTheDocument();
  });
});

it.each(['GET_READY', 'QUESTION', 'REVEAL', 'LEADERBOARD'] as const)(
  'keeps the room code up for late joiners during %s',
  async (step) => {
    await open(step);
    expect(screen.getByText('K7MPX')).toBeInTheDocument();
  }
);

it.each(['LOBBY', 'GET_READY', 'QUESTION', 'REVEAL', 'LEADERBOARD', 'FINAL_RESULTS'] as const)(
  'has nothing to press or type in during %s',
  async (step) => {
    await open(step);
    expect(document.querySelectorAll('button, a, input, form')).toHaveLength(0);
  }
);

describe('connection', () => {
  it('follows the room without a player token', async () => {
    await open('LOBBY');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/rooms/K7MPX/pub/stream');
    expect(init.headers).not.toHaveProperty('X-Player-Token');
  });

  it('keeps the game up when the connection drops, then catches up by itself', async () => {
    await open('QUESTION');
    streams[0].drop();
    await settle();
    expect(screen.getByTestId('text-disconnected')).toBeInTheDocument();
    expect(screen.getByText('Example question?')).toBeInTheDocument();

    await settle(1_000);
    expect(streams).toHaveLength(2);
    await send(sampleSnapshot('REVEAL', AS_SCREEN));
    expect(screen.queryByTestId('text-disconnected')).toBeNull();
    expect(screen.getByText('Sample answer')).toBeInTheDocument();
  });

  it('says so when there is no such room', async () => {
    refusal = new Response(JSON.stringify({ message: 'Room not found' }), { status: 404 });
    await open();
    expect(screen.getByText('There is no open room K7MPX.')).toBeInTheDocument();
  });

  it('keeps the final results up after the room has expired', async () => {
    await open('FINAL_RESULTS');
    refusal = new Response(JSON.stringify({ message: 'Room expired' }), { status: 404 });
    streams[0].drop();
    await settle(1_000);
    expect(screen.getByTestId('pub-winner')).toHaveTextContent('Winner: Olu');
    expect(screen.queryByTestId('text-disconnected')).toBeNull();
  });
});

describe('the code in the address', () => {
  it('can be typed in lower case', async () => {
    codeInAddress = 'k7mpx';
    await open();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/rooms/K7MPX/pub/stream');
  });

  it('is checked before asking the server', async () => {
    codeInAddress = 'K7MP';
    await open();
    expect(screen.getByText('“K7MP” isn’t a room code.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
