import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, type UseMutationResult } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  AcceptPubAnswerRequest,
  EndPubGameRequest,
  NewPubGameRequest,
  PausePubGameRequest,
  PubActionResponse,
  PubSnapshot,
  RemovePubPlayerRequest,
  SkipPubStepRequest,
  StartPubGameRequest,
  SubmitPubAnswerRequest,
  SubmitPubAnswerResponse,
} from '@shared/models/pub';

import { isRoomConflict, parseResponse, type RoomActionError } from '@/hooks/use-room';
import {
  fetchPubState,
  openPubStream,
  playerTokenHeaders,
  pubRoomUrl,
  type PubStream,
} from '@/lib/pub-stream';
import type { RoomSession } from '@/lib/room-session';

const ACTION_TIMEOUT_MS = 8_000;

// Some browsers, mainly on iPhones, can hold back a live update (STE-345). These
// say when to ask for the state instead of waiting for the stream.
/** The server takes answers for 1.5 s after zero, so a question ends that much later. */
const LATE_ANSWER_MS = 1_500;
const OVERDUE_MS = 750;
const LATE_ARRIVAL_MS = 1_000;
/** On a device where updates have arrived late. 40 requests a minute, of 100 allowed. */
const CHECK_INTERVAL_MS = 1_500;

interface ReceivedSnapshot {
  snapshot: PubSnapshot;
  /**
   * `performance.now()` when this should have arrived. Countdowns run from here, so
   * they match on every device even if an update was held up on the way.
   */
  receivedAt: number;
}

/** The same version can come twice, because it doesn't count phones coming and going. */
function isOlder(a: PubSnapshot, b: PubSnapshot): boolean {
  return a.version === b.version ? a.sentAt < b.sentAt : a.version < b.version;
}

/** How long after `received` to ask for the state, or null to rely on the stream. */
function checkDelayMs({ snapshot, receivedAt }: ReceivedSnapshot, isStreamLate: boolean) {
  if (isStreamLate) return CHECK_INTERVAL_MS;
  if (!('timer' in snapshot) || snapshot.timer.paused) return null;
  const graceMs = snapshot.step === 'QUESTION' ? LATE_ANSWER_MS : 0;
  const endsAt = receivedAt + snapshot.timer.remainingMs + graceMs;
  return Math.max(endsAt - performance.now(), 0) + OVERDUE_MS;
}

export interface UsePubStreamResult {
  received: ReceivedSnapshot | undefined;
  isReconnecting: boolean;
  /** Set when the server turned this phone away for good, for example with a 401. */
  refusal: RoomActionError | null;
  applySnapshot: (snapshot: PubSnapshot) => void;
  reconnect: () => void;
}

/** Follows a pub room live. Pass a null token to follow it as the shared screen. */
export function usePubStream(code: string, token: string | null): UsePubStreamResult {
  const [received, setReceived] = useState<ReceivedSnapshot>();
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [refusal, setRefusal] = useState<RoomActionError | null>(null);
  const [isStreamLate, setIsStreamLate] = useState(false);
  const [failedChecks, setFailedChecks] = useState(0);
  const streamRef = useRef<PubStream | null>(null);
  // This device's clock minus the server's, from the fastest delivery so far.
  const clockOffsetRef = useRef(Infinity);

  // An action's response, a check and the stream can arrive out of order.
  const applySnapshot = useCallback((snapshot: PubSnapshot) => {
    const arrivedAt = performance.now();
    clockOffsetRef.current = Math.min(clockOffsetRef.current, arrivedAt - snapshot.sentAt);
    const receivedAt = snapshot.sentAt + clockOffsetRef.current;
    if (arrivedAt - receivedAt > LATE_ARRIVAL_MS) setIsStreamLate(true);
    setReceived((current) =>
      current && isOlder(snapshot, current.snapshot) ? current : { snapshot, receivedAt }
    );
  }, []);

  const reconnect = useCallback(() => streamRef.current?.reconnect(), []);

  useEffect(() => {
    const stream = openPubStream({
      code,
      token,
      onSnapshot: (snapshot) => {
        applySnapshot(snapshot);
        setIsReconnecting(false);
      },
      onDrop: () => setIsReconnecting(true),
      onRefused: setRefusal,
    });
    streamRef.current = stream;

    // A sleeping phone can lose its connection without noticing, so always ask for
    // the current state when it wakes up.
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') stream.reconnect();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', stream.reconnect);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', stream.reconnect);
      stream.close();
      streamRef.current = null;
    };
  }, [code, token, applySnapshot]);

  // Ask at once on opening, which also sets the clock, then whenever an update is due.
  const isOver = refusal !== null;
  useEffect(() => {
    const delayMs = received ? checkDelayMs(received, isStreamLate) : 0;
    if (isOver || delayMs === null) return;
    let isCurrent = true;
    const request = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(
      () => {
        timeout = setTimeout(() => request.abort(), ACTION_TIMEOUT_MS);
        fetchPubState(code, token, request.signal)
          .then((snapshot) => !request.signal.aborted && applySnapshot(snapshot))
          // The stream deals with lost connections and refusals; just try again.
          .catch(() => isCurrent && setFailedChecks((count) => count + 1))
          .finally(() => clearTimeout(timeout));
      },
      failedChecks > 0 ? Math.max(delayMs, CHECK_INTERVAL_MS) : delayMs
    );
    return () => {
      isCurrent = false;
      clearTimeout(timer);
      clearTimeout(timeout);
      request.abort();
    };
  }, [code, token, received, isStreamLate, isOver, failedChecks, applySnapshot]);

  return { received, isReconnecting, refusal, applySnapshot, reconnect };
}

async function postPubAction<TReq, TRes>(
  session: RoomSession,
  action: string,
  body: TReq
): Promise<TRes> {
  // Without a limit, a request lost on bad Wi-Fi would leave its button stuck.
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), ACTION_TIMEOUT_MS);
  try {
    const res = await fetch(pubRoomUrl(session.code, action), {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...playerTokenHeaders(session.token) },
      body: JSON.stringify(body),
      signal: timeout.signal,
    });
    return await parseResponse<TRes>(res);
  } catch (error) {
    if ((error as Partial<RoomActionError>).status !== undefined) throw error;
    throw new Error('Couldn’t reach the game. Please try again.', { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

type PubMutation<TReq, TRes = PubActionResponse> = UseMutationResult<TRes, Error, TReq>;

export interface UsePubRoomResult {
  received: ReceivedSnapshot | undefined;
  isReconnecting: boolean;
  refusal: RoomActionError | null;
  answer: PubMutation<SubmitPubAnswerRequest, SubmitPubAnswerResponse>;
  start: PubMutation<StartPubGameRequest>;
  pause: PubMutation<PausePubGameRequest>;
  skip: PubMutation<SkipPubStepRequest>;
  end: PubMutation<EndPubGameRequest>;
  newGame: PubMutation<NewPubGameRequest>;
  acceptAnswer: PubMutation<AcceptPubAnswerRequest>;
  removePlayer: PubMutation<RemovePubPlayerRequest>;
}

/** One phone's view of a pub room, and everything a player or host can do in it. */
export function usePubRoom(session: RoomSession): UsePubRoomResult {
  const { received, isReconnecting, refusal, applySnapshot, reconnect } = usePubStream(
    session.code,
    session.token
  );

  function handleError(error: Error) {
    // Refused by the server: this phone is out of date, so get the current state.
    const { status } = error as Partial<RoomActionError>;
    if (status === 401 || isRoomConflict(error)) reconnect();
    if (status !== 401) toast.error(error.message);
  }

  // A pause or skip that loses a race with the game clock isn't worth a message.
  function handleClockError(error: Error) {
    if (isRoomConflict(error)) reconnect();
    else handleError(error);
  }

  function actionOptions<TReq>(action: string, onError = handleError) {
    return {
      mutationFn: (body: TReq) => postPubAction<TReq, PubActionResponse>(session, action, body),
      // Fail now rather than wait for a connection: by then the moment has passed.
      networkMode: 'always' as const,
      onSuccess: (response: PubActionResponse) => applySnapshot(response.snapshot),
      onError,
    };
  }

  const answer = useMutation({
    mutationFn: (body: SubmitPubAnswerRequest) =>
      postPubAction<SubmitPubAnswerRequest, SubmitPubAnswerResponse>(session, 'answer', body),
    networkMode: 'always',
    onError: handleError,
  });
  // A later game in this room can ask the same question again, so forget the last
  // answer as soon as its question is over.
  const { reset: resetAnswer } = answer;
  const step = received?.snapshot.step;
  useEffect(() => {
    if (step !== 'QUESTION') resetAnswer();
  }, [step, resetAnswer]);

  const start = useMutation(actionOptions<StartPubGameRequest>('start'));
  const pause = useMutation(actionOptions<PausePubGameRequest>('pause', handleClockError));
  const skip = useMutation(actionOptions<SkipPubStepRequest>('skip', handleClockError));
  const end = useMutation(actionOptions<EndPubGameRequest>('end'));
  const newGame = useMutation(actionOptions<NewPubGameRequest>('new-game'));
  const acceptAnswer = useMutation(actionOptions<AcceptPubAnswerRequest>('accept-answer'));
  const removePlayer = useMutation(actionOptions<RemovePubPlayerRequest>('remove-player'));

  return {
    received,
    isReconnecting,
    refusal,
    answer,
    start,
    pause,
    skip,
    end,
    newGame,
    acceptAnswer,
    removePlayer,
  };
}
