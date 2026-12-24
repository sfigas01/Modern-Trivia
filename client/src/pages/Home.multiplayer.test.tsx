import '@testing-library/jest-dom/vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Home from './Home';
import { GameProvider } from '@/lib/store';
import { getRoomSession, saveRoomSession } from '@/lib/room-session';

// Stub localStorage for jsdom compatibility
const storage: Record<string, string> = {};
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
  key: (index: number) => Object.keys(storage)[index] ?? null,
  get length() {
    return Object.keys(storage).length;
  },
});

function createFetchMock() {
  return vi.fn(() =>
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ questions: [], categories: [] }),
    } as Response)
  );
}

function createRoomAwareFetchMock(roomResponse: { status: number; body?: unknown }) {
  return vi.fn((input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

    if (url.includes('/api/rooms/')) {
      const ok = roomResponse.status >= 200 && roomResponse.status < 300;
      return Promise.resolve({
        ok,
        status: roomResponse.status,
        json: () => Promise.resolve(roomResponse.body ?? {}),
      } as Response);
    }

    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ questions: [], categories: [] }),
    } as Response);
  });
}

// ---------------------------------------------------------------------------
// Mocks — same as Home.test.tsx, but with MULTIPLAYER enabled
// ---------------------------------------------------------------------------

const mockSetLocation = vi.fn();

vi.mock('wouter', () => ({
  useLocation: () => ['/', mockSetLocation],
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const flags = vi.hoisted(() => ({ MULTIPLAYER: true, PIXEL_UI: false, PUB_MODE: true }));

vi.mock('@/lib/featureFlags', () => flags);

const auth = vi.hoisted(() => ({ isAuthenticated: false, isAdmin: false }));

vi.mock('@/hooks/use-auth', () => ({
  useAuth: () => ({
    user: auth.isAuthenticated ? { email: 'host@example.com' } : null,
    isLoading: false,
    isAuthenticated: auth.isAuthenticated,
    logout: vi.fn(),
    isLoggingOut: false,
  }),
}));

vi.mock('@/hooks/use-admin', () => ({
  useAdmin: () => ({
    isAdmin: auth.isAdmin,
    isLoading: false,
    error: null,
  }),
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: React.forwardRef(
      (
        {
          children,
          layout: _layout,
          ...props
        }: React.HTMLAttributes<HTMLDivElement> & {
          layout?: boolean;
        },
        ref: React.Ref<HTMLDivElement>
      ) => (
        <div ref={ref} {...props}>
          {children}
        </div>
      )
    ),
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function renderHome() {
  return render(
    <GameProvider>
      <Home />
    </GameProvider>
  );
}

// Answers each room address with its own response; `null` never answers.
function createRoomsFetchMock(rooms: Record<string, Response | null>) {
  return vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const response = rooms[String(input)];
    if (response) return Promise.resolve(response);
    if (response === null) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    return Promise.resolve(new Response(JSON.stringify({ questions: [], categories: [] })));
  });
}

function pubSnapshot(step: string) {
  return new Response(`event: snapshot\ndata: ${JSON.stringify({ mode: 'pub', step })}\n\n`);
}

describe('Home page with VITE_MULTIPLAYER enabled', () => {
  beforeEach(() => {
    localStorage.clear();
    mockSetLocation.mockClear();
    auth.isAuthenticated = false;
    auth.isAdmin = false;
    vi.stubGlobal('fetch', createFetchMock());
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders the mode chooser instead of the solo setup screen', () => {
    renderHome();
    expect(screen.getByTestId('button-mode-solo')).toBeDefined();
    expect(screen.getByTestId('button-mode-host')).toBeDefined();
    expect(screen.getByTestId('button-mode-join')).toBeDefined();
    expect(screen.queryByText('Team Setup')).toBeNull();
  });

  describe('account links on the mode chooser (STE-239)', () => {
    it('offers Sign In and hides Admin when signed out', () => {
      renderHome();
      expect(screen.getByTestId('button-login')).toBeInTheDocument();
      expect(screen.queryByTestId('link-admin')).toBeNull();
    });

    it('hides Admin from a signed-in non-admin', () => {
      auth.isAuthenticated = true;
      renderHome();
      expect(screen.getByTestId('button-logout')).toHaveTextContent('Sign Out (host)');
      expect(screen.queryByTestId('link-admin')).toBeNull();
    });

    it('lets a signed-in admin open the Admin Panel', () => {
      auth.isAuthenticated = true;
      auth.isAdmin = true;
      renderHome();
      fireEvent.click(screen.getByTestId('link-admin'));
      expect(mockSetLocation).toHaveBeenCalledWith('/admin');
    });
  });

  describe('invite QR code (?code=)', () => {
    afterEach(() => {
      window.history.replaceState(null, '', '/');
    });

    it('forwards a valid ?code= to the join form', () => {
      window.history.replaceState(null, '', '/?code=wxyz2');
      renderHome();
      expect(mockSetLocation).toHaveBeenCalledWith('/join/WXYZ2', { replace: true });
      expect(screen.queryByTestId('button-mode-host')).toBeNull();
    });

    it('ignores an invalid ?code= and shows the mode chooser', () => {
      window.history.replaceState(null, '', '/?code=nope');
      renderHome();
      expect(mockSetLocation).not.toHaveBeenCalled();
      expect(screen.getByTestId('button-mode-host')).toBeDefined();
    });
  });

  it('navigates to /host when "Host a Game" is clicked', () => {
    renderHome();
    fireEvent.click(screen.getByTestId('button-mode-host'));
    expect(mockSetLocation).toHaveBeenCalledWith('/host');
  });

  it('navigates to /join when "Join a Game" is clicked', () => {
    renderHome();
    fireEvent.click(screen.getByTestId('button-mode-join'));
    expect(mockSetLocation).toHaveBeenCalledWith('/join');
  });

  it('shows the existing solo setup flow after clicking "Play Solo"', async () => {
    renderHome();
    fireEvent.click(screen.getByTestId('button-mode-solo'));
    expect(await screen.findByText('Team Setup')).toBeDefined();
  });

  describe('rejoin chip', () => {
    it('does not show a rejoin chip when no session is stored', () => {
      renderHome();
      expect(screen.queryByTestId('button-rejoin-room')).toBeNull();
    });

    it('shows a rejoin chip for a stored session when the room is still active', async () => {
      saveRoomSession({ code: 'ABCDE', playerId: 'player-1', token: 'token-1' });
      vi.stubGlobal('fetch', createRoomAwareFetchMock({ status: 200, body: { status: 'active' } }));

      renderHome();

      expect(await screen.findByTestId('button-rejoin-room')).toHaveTextContent('ABCDE');
    });

    it('clears the session and hides the chip when the room no longer exists', async () => {
      saveRoomSession({ code: 'ABCDE', playerId: 'player-1', token: 'token-1' });
      vi.stubGlobal('fetch', createRoomAwareFetchMock({ status: 404 }));

      renderHome();

      await waitFor(() => expect(getRoomSession('ABCDE')).toBeNull());
      expect(screen.queryByTestId('button-rejoin-room')).toBeNull();
    });

    it('clears the session and hides the chip when the room has been abandoned', async () => {
      saveRoomSession({ code: 'ABCDE', playerId: 'player-1', token: 'token-1' });
      vi.stubGlobal(
        'fetch',
        createRoomAwareFetchMock({ status: 200, body: { status: 'abandoned' } })
      );

      renderHome();

      await waitFor(() => expect(getRoomSession('ABCDE')).toBeNull());
      expect(screen.queryByTestId('button-rejoin-room')).toBeNull();
    });

    it('clears the session and hides the chip when the room has finished', async () => {
      saveRoomSession({ code: 'ABCDE', playerId: 'player-1', token: 'token-1' });
      vi.stubGlobal(
        'fetch',
        createRoomAwareFetchMock({ status: 200, body: { status: 'finished' } })
      );

      renderHome();

      await waitFor(() => expect(getRoomSession('ABCDE')).toBeNull());
      expect(screen.queryByTestId('button-rejoin-room')).toBeNull();
    });

    it('links the chip to the room route for the stored code', async () => {
      saveRoomSession({ code: 'ABCDE', playerId: 'player-1', token: 'token-1' });
      vi.stubGlobal('fetch', createRoomAwareFetchMock({ status: 200, body: { status: 'active' } }));

      renderHome();

      const chip = await screen.findByTestId('button-rejoin-room');
      expect(chip.closest('a')).toHaveAttribute('href', '/room/ABCDE');
    });

    describe('for pub rooms (STE-344)', () => {
      const STREAM = '/api/rooms/PUBAA/pub/stream';
      const refusal = (status: number) =>
        new Response(JSON.stringify({ message: 'No' }), { status });

      beforeEach(() => {
        flags.PUB_MODE = true;
        saveRoomSession({ code: 'PUBAA', playerId: 'player-1', token: 'token-1', mode: 'pub' });
      });

      it.each(['LOBBY', 'QUESTION', 'LEADERBOARD'])(
        'offers a pub room in the %s step, then hangs up',
        async (step) => {
          const fetchMock = createRoomsFetchMock({ [STREAM]: pubSnapshot(step) });
          vi.stubGlobal('fetch', fetchMock);
          renderHome();

          expect(await screen.findByTestId('button-rejoin-room')).toHaveTextContent('PUBAA');
          const calls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/rooms/'));
          expect(calls).toHaveLength(1);
          expect(calls[0][0]).toBe(STREAM);
          expect(calls[0][1]?.headers).toMatchObject({ 'X-Player-Token': 'token-1' });
          expect(calls[0][1]?.signal?.aborted).toBe(true);
        }
      );

      it.each([
        ['no longer exists', () => refusal(404)],
        ['removed this player', () => refusal(401)],
      ])('forgets a pub room that %s', async (_case, respond) => {
        vi.stubGlobal('fetch', createRoomsFetchMock({ [STREAM]: respond() }));
        renderHome();

        await waitFor(() => expect(getRoomSession('PUBAA')).toBeNull());
        expect(screen.queryByTestId('button-rejoin-room')).toBeNull();
      });

      it.each([
        ['the server has a problem', () => refusal(503)],
        ['the game has finished, as another may start', () => pubSnapshot('FINAL_RESULTS')],
      ])('keeps the session but offers nothing when %s', async (_case, respond) => {
        const fetchMock = createRoomsFetchMock({ [STREAM]: respond() });
        vi.stubGlobal('fetch', fetchMock);
        renderHome();

        await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(STREAM, expect.anything()));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(getRoomSession('PUBAA')).not.toBeNull();
        expect(screen.queryByTestId('button-rejoin-room')).toBeNull();
      });

      it('offers another room when the first one gives no answer', async () => {
        saveRoomSession({ code: 'ABCDE', playerId: 'player-2', token: 'token-2' });
        vi.stubGlobal(
          'fetch',
          createRoomsFetchMock({
            [STREAM]: null,
            '/api/rooms/ABCDE': new Response(JSON.stringify({ status: 'active' })),
          })
        );
        renderHome();

        expect(await screen.findByTestId('button-rejoin-room')).toHaveTextContent('ABCDE');
      });

      it('does not check pub rooms with the switch off', async () => {
        flags.PUB_MODE = false;
        saveRoomSession({ code: 'ABCDE', playerId: 'player-2', token: 'token-2' });
        const fetchMock = createRoomsFetchMock({
          '/api/rooms/ABCDE': new Response(JSON.stringify({ status: 'active' })),
        });
        vi.stubGlobal('fetch', fetchMock);
        renderHome();

        expect(await screen.findByTestId('button-rejoin-room')).toHaveTextContent('ABCDE');
        expect(fetchMock).not.toHaveBeenCalledWith(STREAM, expect.anything());
      });
    });
  });
});
