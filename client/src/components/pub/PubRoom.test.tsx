import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PubSnapshot } from '@shared/models/pub';

import { getRoomSession, saveRoomSession } from '@/lib/room-session';
import {
  AS_HOST,
  AS_HOST_ONLY,
  fakeStream,
  HOST_ID,
  OTHER_ID,
  PLAYER_ID,
  sampleSnapshot,
  sampleTimer,
} from './pub-fixtures';
import PubRoom from './PubRoom';

vi.mock('@/hooks/use-auth', () => ({
  useAuth: () => ({ isAuthenticated: false, isLoading: false }),
}));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }));

const SESSION = { code: 'K7MPX', playerId: PLAYER_ID, token: 'secret', mode: 'pub' as const };

let streams: ReturnType<typeof fakeStream>[];
let streamReply: ((signal?: AbortSignal | null) => Response) | null;
let actionReply: (action: string) => Response | Promise<Response>;
let stateReply: () => Promise<Response>;
let stateChecks: number;
let actions: { action: string; body: unknown }[];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

async function settle(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

async function send(snapshot: PubSnapshot) {
  streams[streams.length - 1].send(snapshot);
  await settle();
}

async function open(snapshot?: PubSnapshot) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PubRoom code="K7MPX" session={SESSION} />
    </QueryClientProvider>
  );
  await settle();
  if (snapshot) await send(snapshot);
}

const answerBox = () => screen.getByTestId('input-pub-answer');
const type = (value: string) => fireEvent.change(answerBox(), { target: { value } });
const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  saveRoomSession(SESSION);
  // Newer browsers return a promise from scrollTo.
  vi.stubGlobal('scrollTo', vi.fn().mockResolvedValue(undefined));
  toastError.mockReset();
  streams = [];
  streamReply = null;
  stateReply = () => new Promise(() => {});
  stateChecks = 0;
  actions = [];
  actionReply = (action) =>
    action === 'answer' ? json({ lockedIn: true }) : json({ snapshot: sampleSnapshot('LOBBY') });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const action = url.split('/').pop() ?? '';
      if (action === 'stream') {
        if (streamReply) return streamReply(init.signal);
        const stream = fakeStream(init.signal);
        streams.push(stream);
        return stream.response;
      }
      expect(init.headers).toMatchObject({ 'X-Player-Token': 'secret' });
      if (action === 'state') {
        stateChecks += 1;
        return stateReply();
      }
      actions.push({ action, body: JSON.parse(String(init.body)) });
      return actionReply(action);
    })
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('each step', () => {
  it('shows a loading screen until the first message', async () => {
    await open();
    expect(screen.getByText('Joining the game…')).toBeInTheDocument();
  });

  it('lobby: shows the code and who has joined, with no host buttons', async () => {
    await open(sampleSnapshot('LOBBY'));
    expect(screen.getByText('K7MPX')).toBeInTheDocument();
    expect(within(screen.getByTestId('pub-players')).getByText('Olu')).toBeInTheDocument();
    expect(screen.getByText(/Waiting for the host/)).toBeInTheDocument();
    expect(screen.queryByTestId('button-pub-start')).toBeNull();
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
  });

  it('lobby: gives only the host the shared screen’s address', async () => {
    await open(sampleSnapshot('LOBBY', AS_HOST));
    expect(screen.getByRole('link', { name: 'Open It Here' })).toHaveAttribute(
      'href',
      '/room/K7MPX/screen'
    );

    await send(sampleSnapshot('LOBBY'));
    expect(screen.queryByRole('link', { name: 'Open It Here' })).toBeNull();
  });

  it('get ready: shows the question with time to read it, but no way to answer', async () => {
    await open(sampleSnapshot('GET_READY'));
    expect(screen.getByText('Example question?')).toBeInTheDocument();
    expect(screen.getByTestId('text-pub-countdown')).toHaveTextContent('Answer in 10');
    expect(screen.queryByTestId('input-pub-answer')).toBeNull();
    expect(screen.getByText('Question 7 of 20 · up to 200 points')).toBeInTheDocument();
    expect(screen.getByText('History & Geography')).toBeInTheDocument();
    expect(screen.getByText('Medium')).toBeInTheDocument();
  });

  it('question: shows the question, the time left and an answer box', async () => {
    await open(sampleSnapshot('QUESTION'));
    expect(screen.getByText('Example question?')).toBeInTheDocument();
    expect(screen.getByTestId('text-pub-countdown')).toHaveTextContent('18 seconds left');
    expect(answerBox()).toHaveFocus();
  });

  it('reveal: shows the result, points, speed, rank and answer', async () => {
    await open(sampleSnapshot('REVEAL'));
    const result = screen.getByTestId('pub-my-result');
    expect(result).toHaveTextContent('Correct +170');
    expect(result).toHaveTextContent('Answered in 16.0 s');
    expect(result).toHaveTextContent('You are 2nd of 3');
    expect(screen.getByText('Sample answer')).toBeInTheDocument();
    expect(screen.getByText('Sample explanation.')).toBeInTheDocument();
    expect(screen.getByTestId('pub-correct-players')).toHaveTextContent('Olu');
  });

  it('reveal: stays up with no countdown until the host moves on', async () => {
    await open(sampleSnapshot('REVEAL'));
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.getByText('The host will move on when everyone’s ready')).toBeInTheDocument();
    await settle(10 * 60_000);
    expect(screen.getByTestId('pub-my-result')).toBeInTheDocument();
  });

  it('reveal: tells a wrong answer from no answer', async () => {
    await open(
      sampleSnapshot('REVEAL', {
        myResult: { submittedAnswer: 'oops', verdict: 'INCORRECT', points: 0, answerMs: 900 },
      })
    );
    expect(screen.getByTestId('pub-my-result')).toHaveTextContent('Not this timeoops');

    await send(sampleSnapshot('REVEAL', { myResult: null }));
    expect(screen.getByTestId('pub-my-result')).toHaveTextContent('No answer');
  });

  it('leaderboard: shows own rank and the top players', async () => {
    await open(sampleSnapshot('LEADERBOARD'));
    expect(screen.getByTestId('pub-my-rank')).toHaveTextContent('2nd');
    expect(screen.getByText('13 questions to go')).toBeInTheDocument();
    expect(screen.getByTestId(`pub-standing-${OTHER_ID}`)).toHaveTextContent('#1Olu1,120');
  });

  it('final results: names the winner and shows everyone', async () => {
    await open(sampleSnapshot('FINAL_RESULTS'));
    expect(screen.getByTestId('pub-winner')).toHaveTextContent('Winner: Olu');
    expect(screen.getByTestId(`pub-standing-${HOST_ID}`)).toBeInTheDocument();
  });

  it('final results: shows a tie with shared ranks, and no winner on 0 points', async () => {
    const row = (playerId: string, nickname: string, score: number) => ({
      rank: 1,
      playerId,
      nickname,
      score,
      correctCount: 1,
    });
    const tie = [row(OTHER_ID, 'Olu', 300), row(PLAYER_ID, 'Pat', 300)];
    await open(sampleSnapshot('FINAL_RESULTS', { standings: tie, myStanding: tie[1] }));
    expect(screen.getByTestId('pub-winner')).toHaveTextContent('It’s a tie: Olu & Pat');
    expect(screen.getByTestId(`pub-standing-${PLAYER_ID}`)).toHaveTextContent('#1');

    const none = [row(OTHER_ID, 'Olu', 0), row(PLAYER_ID, 'Pat', 0)];
    await send(sampleSnapshot('FINAL_RESULTS', { standings: none, myStanding: none[1] }));
    expect(screen.getByTestId('pub-winner')).toHaveTextContent('without a winner');
  });
});

describe('answering', () => {
  it('sends one answer, then shows only that it is locked in', async () => {
    let reply!: (response: Response) => void;
    actionReply = () => new Promise((resolve) => (reply = resolve));
    await open(sampleSnapshot('QUESTION'));
    type('  my guess ');
    const form = answerBox().closest('form')!;
    fireEvent.submit(form);
    await settle();
    fireEvent.submit(form);
    await settle();
    reply(json({ lockedIn: true }));
    await settle();

    expect(actions).toEqual([
      { action: 'answer', body: { questionId: 'q-7', answer: 'my guess' } },
    ]);
    expect(screen.queryByTestId('input-pub-answer')).toBeNull();
    const status = screen.getByTestId('pub-question-status');
    expect(status).toHaveTextContent('Locked in');
    expect(status).toHaveTextContent('my guess');

    // Nothing more goes out when time runs out.
    await settle(20_000);
    expect(actions).toHaveLength(1);
  });

  it('gives no hint of right or wrong before the reveal', async () => {
    await open(sampleSnapshot('QUESTION', { lockedIn: true }));
    expect(document.body).not.toHaveTextContent(/correct|wrong|right|score|rank/i);
    expect(document.querySelector('[class*="correct"], [class*="tc-btn--green"]')).toBeNull();
  });

  it('shows locked in after reopening the page mid-question', async () => {
    await open(sampleSnapshot('QUESTION', { lockedIn: true }));
    expect(screen.getByTestId('pub-question-status')).toHaveTextContent('Locked in');
    expect(screen.queryByTestId('input-pub-answer')).toBeNull();
  });

  it('sends whatever is typed when time runs out, once', async () => {
    await open(sampleSnapshot('QUESTION'));
    type('half a wor');
    await settle(17_900);
    expect(actions).toEqual([]);
    await settle(200);
    expect(actions).toEqual([
      { action: 'answer', body: { questionId: 'q-7', answer: 'half a wor' } },
    ]);
    await settle(5_000);
    expect(actions).toHaveLength(1);
  });

  it('sends nothing at zero if nothing was typed', async () => {
    await open(sampleSnapshot('QUESTION'));
    type('   ');
    await settle(19_000);
    expect(actions).toEqual([]);
    expect(answerBox()).toBeDisabled();
    expect(screen.getByTestId('text-pub-countdown')).toHaveTextContent('Time’s up');
  });

  it('sends again at zero if an earlier try failed', async () => {
    actionReply = () => Promise.reject(new TypeError('Failed to fetch'));
    await open(sampleSnapshot('QUESTION'));
    type('my guess');
    await click('Lock in');
    expect(toastError).toHaveBeenCalledWith('Couldn’t reach the game. Please try again.');
    expect(answerBox()).toHaveValue('my guess');

    actionReply = () => json({ lockedIn: true });
    await settle(18_100);
    await settle();
    expect(actions).toHaveLength(2);
    expect(screen.getByTestId('pub-question-status')).toHaveTextContent('Locked in');
  });

  it('counts down from the server’s figure even if the phone clock changes', async () => {
    await open(sampleSnapshot('QUESTION'));
    vi.setSystemTime(new Date('2001-01-01T00:00:00Z'));
    await settle(3_000);
    expect(screen.getByTestId('text-pub-countdown')).toHaveTextContent('15 seconds left');
  });

  it('holds everything while paused, then carries on', async () => {
    await open(sampleSnapshot('QUESTION', sampleTimer(5_000, true)));
    type('my guess');
    await settle(20_000);
    expect(screen.getByTestId('text-pub-countdown')).toHaveTextContent('Paused by the host');
    expect(screen.getByTestId('button-pub-lock-in')).toBeDisabled();
    expect(actions).toEqual([]);

    await send(sampleSnapshot('QUESTION', { version: 4, ...sampleTimer(5_000) }));
    expect(answerBox()).toHaveValue('my guess');
    await settle(5_100);
    expect(actions).toHaveLength(1);
  });

  it('starts the next question empty', async () => {
    await open(sampleSnapshot('QUESTION'));
    type('old');
    const next = sampleSnapshot('QUESTION');
    if (next.step === 'QUESTION') next.question.id = 'q-8';
    await send({ ...next, version: 4 });
    expect(answerBox()).toHaveValue('');
  });

  it('can answer a question that comes up again in the room’s next game', async () => {
    await open(sampleSnapshot('QUESTION'));
    type('my guess');
    fireEvent.submit(answerBox().closest('form')!);
    await settle();
    expect(screen.queryByTestId('input-pub-answer')).toBeNull();
    await send({ ...sampleSnapshot('LOBBY'), version: 4 });
    await send({ ...sampleSnapshot('QUESTION'), version: 5 });
    expect(answerBox()).toHaveValue('');
  });

  it('asks someone who joined mid-question to wait for the next one', async () => {
    await open(sampleSnapshot('QUESTION', { lockedIn: null }));
    expect(screen.getByTestId('pub-question-status')).toHaveTextContent('from the next question');
    expect(screen.queryByTestId('input-pub-answer')).toBeNull();
  });
});

describe('connection', () => {
  it('says so when the connection drops, and catches up after reconnecting', async () => {
    await open(sampleSnapshot('QUESTION'));
    type('my guess');
    streams[0].drop();
    await settle();
    expect(screen.getByTestId('text-disconnected')).toBeInTheDocument();
    expect(answerBox()).toHaveValue('my guess');

    await settle(1_000);
    expect(streams).toHaveLength(2);
    await send(sampleSnapshot('REVEAL', { version: 5 }));
    expect(screen.queryByTestId('text-disconnected')).toBeNull();
    expect(screen.getByTestId('pub-my-result')).toBeInTheDocument();
  });

  it('gets the current state as soon as the phone wakes up', async () => {
    await open(sampleSnapshot('QUESTION'));
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(streams).toHaveLength(2);
    // Same version, but with the time that passed during sleep taken off.
    await send(sampleSnapshot('QUESTION', sampleTimer(4_000)));
    expect(screen.getByTestId('text-pub-countdown')).toHaveTextContent('4 seconds left');
  });

  it('ignores a message older than the one showing', async () => {
    await open(sampleSnapshot('REVEAL', { version: 5 }));
    await send(sampleSnapshot('QUESTION', { version: 4 }));
    expect(screen.getByTestId('pub-my-result')).toBeInTheDocument();
  });

  it('forgets the session and offers to rejoin when removed', async () => {
    await open(sampleSnapshot('LOBBY'));
    streamReply = () => json({ message: 'Invalid token' }, 401);
    streams[0].drop();
    await settle(1_000);
    expect(screen.getByText('You’re no longer in this game')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Join Again' })).toHaveAttribute('href', '/join/K7MPX');
    expect(getRoomSession('K7MPX')).toBeNull();
  });

  it('forgets the session when the room has gone', async () => {
    streamReply = () => json({ message: 'Room not found' }, 404);
    await open();
    expect(screen.getByText('This room has closed.')).toBeInTheDocument();
    expect(getRoomSession('K7MPX')).toBeNull();
  });

  it('keeps the final results up after the room expires', async () => {
    await open(sampleSnapshot('FINAL_RESULTS'));
    streamReply = () => json({ message: 'Room not found' }, 404);
    streams[0].drop();
    await settle(1_000);
    expect(screen.getByTestId('pub-winner')).toBeInTheDocument();
  });
});

// Some iPhone browsers hold a live update back until more data arrives (STE-345).
describe('late updates', () => {
  it('takes the delay off the countdown, then stops relying on the stream', async () => {
    await open(sampleSnapshot('GET_READY'));
    await settle(10_000 + 4_000);
    stateChecks = 0;
    await send(
      sampleSnapshot('QUESTION', {
        version: 4,
        sentAt: Date.now() - 4_000,
        timer: { remainingMs: 30_000, durationMs: 30_000, paused: false },
      })
    );
    expect(screen.getByTestId('text-pub-countdown')).toHaveTextContent('26 seconds left');

    stateReply = async () => json({ snapshot: sampleSnapshot('REVEAL', { version: 5 }) });
    await settle(1_500);
    expect(stateChecks).toBe(1);
    expect(screen.getByTestId('pub-my-result')).toBeInTheDocument();
  });

  it('asks for the question if it hasn’t arrived when the countdown ends', async () => {
    await open(sampleSnapshot('GET_READY'));
    stateChecks = 0;
    stateReply = async () => json({ snapshot: sampleSnapshot('QUESTION', { version: 4 }) });
    await settle(10_700);
    expect(stateChecks).toBe(0);
    await settle(100);
    expect(stateChecks).toBe(1);
    expect(screen.getByText('Example question?')).toBeInTheDocument();
  });

  it('opens from a check if the stream shows nothing, and keeps trying after a failure', async () => {
    stateReply = () => Promise.reject(new TypeError('Failed to fetch'));
    await open();
    expect(stateChecks).toBe(1);
    stateReply = async () => json({ snapshot: sampleSnapshot('LOBBY') });
    await settle(1_500);
    expect(screen.getByText('K7MPX')).toBeInTheDocument();
    // On time and with nothing due, it goes back to only listening.
    await settle(20_000);
    expect(stateChecks).toBe(2);
  });
});

describe('leaving', () => {
  it.each(['LOBBY', 'GET_READY', 'QUESTION', 'REVEAL', 'LEADERBOARD'] as const)(
    'lets a player leave from %s and keeps the way back',
    async (step) => {
      window.history.replaceState(null, '', '/room/K7MPX');
      await open(sampleSnapshot(step));
      await click('Exit');
      await click('Keep playing');
      expect(window.location.pathname).toBe('/room/K7MPX');
      await click('Exit');
      expect(screen.queryByRole('button', { name: 'End for everyone' })).toBeNull();
      await click('Leave game');
      expect(window.location.pathname).toBe('/');
      expect(getRoomSession('K7MPX')).not.toBeNull();
      expect(actions).toEqual([]);
    }
  );

  it('lets the host end the game for everyone, or leave it running', async () => {
    window.history.replaceState(null, '', '/room/K7MPX');
    await open(sampleSnapshot('QUESTION', AS_HOST));
    actionReply = () =>
      json({ snapshot: sampleSnapshot('FINAL_RESULTS', { version: 4, ...AS_HOST }) });
    await click('Exit');
    expect(screen.getByRole('button', { name: 'Leave it running' })).toBeInTheDocument();
    await click('End for everyone');
    expect(actions).toEqual([{ action: 'end', body: {} }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('pub-winner')).toBeInTheDocument();
  });
});

describe('host controls', () => {
  it('starts the game once two people are playing', async () => {
    const lobby = sampleSnapshot('LOBBY', AS_HOST);
    await open({ ...lobby, players: lobby.players.slice(0, 1) });
    expect(screen.getByTestId('button-pub-start')).toBeDisabled();

    await send(lobby);
    actionReply = () => json({ snapshot: sampleSnapshot('GET_READY', { version: 4, ...AS_HOST }) });
    await click('Start Game');
    expect(actions).toEqual([{ action: 'start', body: { excludeQuestionIds: [] } }]);
    expect(screen.getByText('Example question?')).toBeInTheDocument();
  });

  it('pauses, resumes and skips the step that is showing', async () => {
    await open(sampleSnapshot('LEADERBOARD', AS_HOST));
    actionReply = () =>
      json({
        snapshot: sampleSnapshot('LEADERBOARD', {
          version: 4,
          ...AS_HOST,
          ...sampleTimer(4_000, true),
        }),
      });
    await click('Pause');
    await click('Resume');
    await click('Skip');
    expect(actions).toEqual([
      { action: 'pause', body: { paused: true } },
      { action: 'pause', body: { paused: false } },
      { action: 'skip', body: { step: 'LEADERBOARD', questionIndex: 6 } },
    ]);
  });

  it('moves on from the reveal when the host says so', async () => {
    await open(sampleSnapshot('REVEAL', AS_HOST));
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    actionReply = () => json({ snapshot: sampleSnapshot('GET_READY', { version: 4, ...AS_HOST }) });
    await click('Next');
    expect(actions).toEqual([{ action: 'skip', body: { step: 'REVEAL', questionIndex: 6 } }]);
    await send(sampleSnapshot('REVEAL', { version: 5, questionIndex: 19, ...AS_HOST }));
    expect(screen.getByRole('button', { name: 'Final results' })).toBeInTheDocument();
  });

  it('catches up quietly when a skip loses a race with the clock', async () => {
    await open(sampleSnapshot('REVEAL', AS_HOST));
    actionReply = () => json({ message: 'The game has moved on' }, 409);
    await click('Next');
    expect(toastError).not.toHaveBeenCalled();
    expect(streams).toHaveLength(2);
  });

  it('keeps the menu one tap away while the host is typing', async () => {
    await open(sampleSnapshot('QUESTION', AS_HOST));
    expect(answerBox()).toBeInTheDocument();
    await click('Host');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });

  it('gives a host who only runs the game controls instead of an answer box', async () => {
    await open(sampleSnapshot('QUESTION', { ...AS_HOST_ONLY, lockedIn: null }));
    expect(screen.queryByTestId('input-pub-answer')).toBeNull();
    expect(screen.queryByText(/next question/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();
  });

  it('ends the game and removes a player only on a second tap', async () => {
    const leaderboard = sampleSnapshot('LEADERBOARD', AS_HOST);
    actionReply = () => json({ snapshot: leaderboard });
    await open(leaderboard);
    await click('More');
    await click('Remove Olu');
    await click('End game');
    expect(actions).toEqual([]);
    await click('Confirm removing Olu');
    await click('End it for everyone?');
    expect(actions).toEqual([
      { action: 'remove-player', body: { playerId: OTHER_ID } },
      { action: 'end', body: {} },
    ]);
    expect(screen.queryByRole('button', { name: 'Remove Hana' })).toBeNull();
  });

  it('accepts a wrong answer for everyone who typed it', async () => {
    const wrongAnswerGroups = [{ answer: 'close enough', playerIds: [PLAYER_ID, OTHER_ID] }];
    await open(sampleSnapshot('REVEAL', { ...AS_HOST, wrongAnswerGroups }));
    expect(screen.getByTestId('pub-wrong-answers')).toHaveTextContent('Pat, Olu');
    await click('Accept close enough');
    expect(actions).toEqual([
      { action: 'accept-answer', body: { questionId: 'q-7', answer: 'close enough' } },
    ]);
  });

  it('shows no host controls to other players', async () => {
    await open(sampleSnapshot('REVEAL'));
    expect(screen.queryByRole('group', { name: 'Host controls' })).toBeNull();
    expect(screen.queryByTestId('pub-wrong-answers')).toBeNull();
  });
});

describe('another game', () => {
  it('lets the host pick new categories and takes everyone back to the lobby', async () => {
    await open(sampleSnapshot('FINAL_RESULTS', { ...AS_HOST, categories: ['Sports'] }));
    await click('New Game');
    expect(screen.getByRole('button', { name: 'Sports' })).toHaveAttribute('aria-pressed', 'true');
    await click('Sports');
    await click('Technology');
    await click('10 questions');
    actionReply = () => json({ snapshot: sampleSnapshot('LOBBY', { version: 4, ...AS_HOST }) });
    await click('Open the Lobby');
    expect(actions).toEqual([
      { action: 'new-game', body: { categories: ['Technology'], questionCount: 10 } },
    ]);
    expect(screen.getByText('K7MPX')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start Game' })).toBeInTheDocument();
  });

  it('uses all categories when none is picked, and can be called off', async () => {
    await open(sampleSnapshot('FINAL_RESULTS', { ...AS_HOST, categories: ['Sports'] }));
    await click('New Game');
    await click('Back to Results');
    expect(screen.getByTestId('pub-winner')).toBeInTheDocument();
    await click('New Game');
    await click('All');
    await click('Open the Lobby');
    expect(actions[0].body).toEqual({ categories: ['All'], questionCount: 20 });
  });

  it('keeps a player’s place, whether they wait or go home', async () => {
    await open(sampleSnapshot('FINAL_RESULTS'));
    expect(screen.queryByRole('button', { name: 'New Game' })).toBeNull();
    await send(sampleSnapshot('LOBBY', { version: 4 }));
    expect(screen.getByText(/You’re in!/)).toBeInTheDocument();
    await send(sampleSnapshot('FINAL_RESULTS', { version: 5 }));
    await click('Back to Home');
    expect(getRoomSession('K7MPX')).not.toBeNull();
  });
});

describe('phone keyboard', () => {
  it('fits the question screen into the part the keyboard leaves visible', async () => {
    const viewport = Object.assign(new EventTarget(), { offsetTop: 0, height: 800, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    await open(sampleSnapshot('QUESTION'));
    const screenArea = answerBox().closest<HTMLElement>('.tc-pub-play')!;
    expect(screenArea.style.height).toBe('800px');

    Object.assign(viewport, { offsetTop: 40, height: 380 });
    act(() => void viewport.dispatchEvent(new Event('resize')));
    expect(screenArea.style.height).toBe('380px');
    expect(screenArea.style.top).toBe('40px');
  });
});
