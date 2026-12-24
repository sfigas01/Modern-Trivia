import '@testing-library/jest-dom/vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createPubRoomRequestSchema, joinPubRoomRequestSchema } from '@shared/models/pub';

import HostGame from './HostGame';
import JoinGame from './JoinGame';
import { GameProvider } from '@/lib/store';
import { getRoomSession, saveRoomSession } from '@/lib/room-session';

// Hosting and joining pub rooms (STE-338), in both layouts.

const storage: Record<string, string> = {};
function stubLocalStorage() {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage[key] ?? null,
    setItem: (key: string, value: string) => {
      storage[key] = value;
    },
    removeItem: (key: string) => {
      delete storage[key];
    },
    clear: () => {
      for (const key of Object.keys(storage)) delete storage[key];
    },
  });
}

const flags = vi.hoisted(() => ({
  MULTIPLAYER: true,
  PUB_MODE: true,
  THEME_ROUNDS: true,
  PIXEL_UI: false,
}));
const mockSetLocation = vi.hoisted(() => vi.fn());
const route = vi.hoisted(() => ({ params: {} as { code?: string } }));
const toastError = vi.hoisted(() => vi.fn());

vi.mock('@/lib/featureFlags', () => flags);
vi.mock('wouter', () => ({
  useLocation: () => ['/', mockSetLocation],
  useParams: () => route.params,
  Link: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }));

const PLAYER = { playerId: '11111111-1111-4111-8111-111111111111', token: 'test-token' };

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

type Handler = (body: Record<string, unknown>) => Response;

// Answers each POST from `routes` and records it. Anything else under /api/rooms fails the test.
function stubFetch(routes: Record<string, Handler>) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith('/api/questions')) {
        return json(200, { questions: [], categories: ['Sports', 'Music'] });
      }
      const handler = routes[path];
      if (!handler) throw new Error(`Unhandled fetch: ${path}`);
      const body = JSON.parse(init?.body as string);
      calls.push({ path, body });
      return handler(body);
    })
  );
  return calls;
}

function renderPage(page: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <GameProvider>{page}</GameProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  stubLocalStorage();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  localStorage.clear();
  mockSetLocation.mockClear();
  toastError.mockClear();
  route.params = {};
  flags.PUB_MODE = true;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each([
  ['classic', false],
  ['pixel', true],
])('hosting in the %s layout', (_name, pixel) => {
  beforeEach(() => {
    flags.PIXEL_UI = pixel;
  });

  const created = () => json(200, { code: 'ABCD2', ...PLAYER });
  const press = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }));

  it('offers no game type with the switch off', async () => {
    flags.PUB_MODE = false;
    stubFetch({});
    renderPage(<HostGame />);

    expect(await screen.findByText('Number of Rounds')).toBeInTheDocument();
    expect(screen.queryByText('Game Type')).not.toBeInTheDocument();
  });

  it('starts on the turn-based game and still creates one', async () => {
    const calls = stubFetch({ '/api/rooms': created });
    renderPage(<HostGame />);

    expect(await screen.findByRole('button', { name: /^Take turns/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    fireEvent.change(screen.getByTestId('input-nickname'), { target: { value: 'Steph' } });
    fireEvent.click(screen.getByTestId('button-create-room'));

    await waitFor(() => expect(mockSetLocation).toHaveBeenCalledWith('/room/ABCD2'));
    expect(calls[0].body).toMatchObject({ numRounds: 10, opponentDisputeVotingEnabled: false });
    expect(getRoomSession('ABCD2')).toEqual({ code: 'ABCD2', ...PLAYER });
  });

  it('creates a pub room with 20 questions and a playing host by default', async () => {
    const calls = stubFetch({ '/api/rooms/pub': created });
    renderPage(<HostGame />);

    fireEvent.click(await screen.findByRole('button', { name: /^Pub mode/ }));
    expect(screen.queryByText('Number of Rounds')).not.toBeInTheDocument();
    expect(screen.queryByTestId('input-theme')).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('input-nickname'), { target: { value: ' Steph ' } });
    fireEvent.click(screen.getByTestId('button-create-room'));

    await waitFor(() => expect(mockSetLocation).toHaveBeenCalledWith('/room/ABCD2'));
    expect(calls).toEqual([
      {
        path: '/api/rooms/pub',
        body: { nickname: 'Steph', categories: ['All'], questionCount: 20, hostPlays: true },
      },
    ]);
    expect(createPubRoomRequestSchema.safeParse(calls[0].body).success).toBe(true);
    expect(getRoomSession('ABCD2')).toEqual({ code: 'ABCD2', ...PLAYER, mode: 'pub' });
  });

  it('sends the chosen categories, length and role', async () => {
    const calls = stubFetch({ '/api/rooms/pub': created });
    renderPage(<HostGame />);

    fireEvent.click(await screen.findByRole('button', { name: /^Pub mode/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Sports/ }));
    press(/^30 questions$/);
    press(/^Just run it/);
    fireEvent.change(screen.getByTestId('input-nickname'), { target: { value: 'Steph' } });
    fireEvent.click(screen.getByTestId('button-create-room'));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({
      nickname: 'Steph',
      categories: ['Sports'],
      questionCount: 30,
      hostPlays: false,
    });
  });
});

describe.each([
  ['classic', false],
  ['pixel', true],
])('joining in the %s layout', (_name, pixel) => {
  const TURNS = '/api/rooms/ABCD2/join';
  const PUB = '/api/rooms/ABCD2/pub/join';
  const refusePub = () => json(409, { message: 'This is a pub mode room', mode: 'pub' });
  const joined = () => json(200, { ...PLAYER, snapshot: {} });

  beforeEach(() => {
    flags.PIXEL_UI = pixel;
    route.params = { code: 'ABCD2' };
  });

  async function join(nickname: string) {
    fireEvent.change(await screen.findByTestId('input-nickname'), { target: { value: nickname } });
    await waitFor(() => expect(screen.getByTestId('button-join-room')).toBeEnabled());
    fireEvent.click(screen.getByTestId('button-join-room'));
  }

  it('moves on to the pub route when the room is a pub room', async () => {
    const calls = stubFetch({ [TURNS]: refusePub, [PUB]: joined });
    renderPage(<JoinGame />);
    await join('Alex');

    await waitFor(() => expect(mockSetLocation).toHaveBeenCalledWith('/room/ABCD2'));
    expect(calls.map((call) => call.path)).toEqual([TURNS, PUB]);
    expect(calls[1].body).toEqual({ nickname: 'Alex', excludeQuestionIds: [] });
    expect(joinPubRoomRequestSchema.safeParse(calls[1].body).success).toBe(true);
    expect(getRoomSession('ABCD2')).toEqual({ code: 'ABCD2', ...PLAYER, mode: 'pub' });
    expect(toastError).not.toHaveBeenCalled();
  });

  it('says a nickname is taken, then retries on the pub route only', async () => {
    const calls = stubFetch({
      [TURNS]: refusePub,
      [PUB]: ({ nickname }) =>
        nickname === 'Alex' ? json(409, { message: 'Nickname is already taken' }) : joined(),
    });
    renderPage(<JoinGame />);
    await join('Alex');
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Nickname is already taken'));
    expect(getRoomSession('ABCD2')).toBeNull();

    await join('Sam');
    await waitFor(() => expect(mockSetLocation).toHaveBeenCalledWith('/room/ABCD2'));
    expect(calls.map((call) => call.path)).toEqual([TURNS, PUB, PUB]);
  });

  it('says when the room is full', async () => {
    stubFetch({ [TURNS]: refusePub, [PUB]: () => json(409, { message: 'Room is full' }) });
    renderPage(<JoinGame />);
    await join('Alex');

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Room is full'));
    expect(mockSetLocation).not.toHaveBeenCalled();
  });

  it('does not try the pub route for other refusals', async () => {
    const calls = stubFetch({ [TURNS]: () => json(409, { message: 'Game has already started' }) });
    renderPage(<JoinGame />);
    await join('Alex');

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Game has already started'));
    expect(calls).toHaveLength(1);
  });

  it('asks about each room again when the code changes', async () => {
    const calls = stubFetch({
      [TURNS]: refusePub,
      [PUB]: () => json(409, { message: 'Room is full' }),
      '/api/rooms/WXYZ2/join': joined,
    });
    renderPage(<JoinGame />);
    await join('Alex');
    await waitFor(() => expect(toastError).toHaveBeenCalled());

    fireEvent.change(screen.getByTestId('input-code'), { target: { value: 'WXYZ2' } });
    await join('Alex');
    await waitFor(() => expect(mockSetLocation).toHaveBeenCalledWith('/room/WXYZ2'));
    expect(calls.at(-1)?.path).toBe('/api/rooms/WXYZ2/join');
    expect(getRoomSession('WXYZ2')).toEqual({ code: 'WXYZ2', ...PLAYER });
  });

  it('only shows the message with the switch off', async () => {
    flags.PUB_MODE = false;
    const calls = stubFetch({ [TURNS]: refusePub });
    renderPage(<JoinGame />);
    await join('Alex');

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('This is a pub mode room'));
    expect(calls).toHaveLength(1);
  });

  it('takes a phone that already joined straight back to the pub room', async () => {
    stubFetch({});
    saveRoomSession({ code: 'ABCD2', ...PLAYER, mode: 'pub' });
    renderPage(<JoinGame />);

    await waitFor(() =>
      expect(mockSetLocation).toHaveBeenCalledWith('/room/ABCD2', { replace: true })
    );
  });

  it.each([
    ['a turn-based session', true, undefined],
    ['the switch off', false, 'pub' as const],
  ])('keeps showing the form with %s', async (_case, pubMode, mode) => {
    flags.PUB_MODE = pubMode;
    stubFetch({});
    saveRoomSession({ code: 'ABCD2', ...PLAYER, mode });
    renderPage(<JoinGame />);

    expect(await screen.findByTestId('input-code')).toHaveValue('ABCD2');
    expect(mockSetLocation).not.toHaveBeenCalled();
  });
});
