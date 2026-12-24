import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, type UseMutationResult } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  AcceptPubAnswerRequest,
  EndPubGameRequest,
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
import { openPubStream, playerTokenHeaders, pubRoomUrl, type PubStream } from '@/lib/pub-stream';
import type { RoomSession } from '@/lib/room-session';

const ACTION_TIMEOUT_MS = 8_000;

interface ReceivedSnapshot {
  snapshot: PubSnapshot;
  /** `performance.now()` on arrival. Countdowns run from here, not from a wall clock. */
  receivedAt: number;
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
  const streamRef = useRef<PubStream | null>(null);

  // An action's response and the stream can arrive out of order, so never go back
  // to an older version. The same version again is still useful after reconnecting:
  // it carries a fresh countdown.
  const applySnapshot = useCallback((snapshot: PubSnapshot) => {
    const receivedAt = performance.now();
    setReceived((current) =>
      current && current.snapshot.version > snapshot.version ? current : { snapshot, receivedAt }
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
  const start = useMutation(actionOptions<StartPubGameRequest>('start'));
  const pause = useMutation(actionOptions<PausePubGameRequest>('pause', handleClockError));
  const skip = useMutation(actionOptions<SkipPubStepRequest>('skip', handleClockError));
  const end = useMutation(actionOptions<EndPubGameRequest>('end'));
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
    acceptAnswer,
    removePlayer,
  };
}
