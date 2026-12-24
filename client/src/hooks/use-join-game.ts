import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useParams } from 'wouter';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { JoinPubRoomRequest, JoinPubRoomResponse } from '@shared/models/pub';
import type { JoinRoomRequest, JoinRoomResponse, RoomMode } from '@shared/models/rooms';

import { PUB_MODE } from '@/lib/featureFlags';
import { getGuestSeenIds } from '@/lib/guest-seen';
import { getStableGuestSubjectId } from '@/lib/guest-subject';
import { isRoomCode } from '@/lib/room-code';
import { getRoomSession, saveRoomSession } from '@/lib/room-session';

class JoinRoomError extends Error {
  constructor(
    message: string,
    // Set when the room belongs to the other kind of game.
    readonly roomMode?: unknown
  ) {
    super(message);
  }
}

async function postJoin<T>(url: string, body: JoinRoomRequest | JoinPubRoomRequest): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    let message = res.statusText;
    let roomMode: unknown;
    try {
      const data = await res.json();
      if (typeof data?.message === 'string') message = data.message;
      roomMode = data?.mode;
    } catch {
      // response had no JSON body; fall back to statusText
    }
    throw new JoinRoomError(message, roomMode);
  }

  return res.json() as Promise<T>;
}

function joinTurnsRoom(code: string, nickname: string) {
  return postJoin<JoinRoomResponse>(`/api/rooms/${encodeURIComponent(code)}/join`, {
    nickname,
    // Send this browser's locally-seen question ids so room-wide selection can
    // exclude questions this player has already seen, not just the host's
    // (STE-273). Ignored server-side for signed-in players.
    excludeQuestionIds: getGuestSeenIds(),
    stableGuestSubjectId: getStableGuestSubjectId(),
  });
}

function joinPubRoom(code: string, nickname: string) {
  return postJoin<JoinPubRoomResponse>(`/api/rooms/${encodeURIComponent(code)}/pub/join`, {
    nickname,
    excludeQuestionIds: getGuestSeenIds(),
  });
}

// State and handlers for the Join a Game screen, shared by the classic and
// pixel (VITE_PIXEL_UI) layouts.
export function useJoinGame() {
  const { code: codeFromRoute } = useParams<{ code?: string }>();
  const [, setLocation] = useLocation();
  // The code arrives pre-filled from `/join/:code` or a scanned invite QR
  // (`?code=`, STE-288); the player then only needs a nickname.
  const [initialCode] = useState(() =>
    (codeFromRoute ?? new URLSearchParams(window.location.search).get('code') ?? '')
      .trim()
      .toUpperCase()
  );
  const [code, setCode] = useState(initialCode);
  const isPrefilled = isRoomCode(initialCode);
  const [nickname, setNickname] = useState('');

  // The last code the server said is a pub room, so trying another nickname
  // doesn't ask the turn-based route again.
  const pubCodeRef = useRef<string | null>(null);

  // A phone that already joined this pub room goes back to its place in it
  // instead of joining again. Before paint, so the form doesn't flash.
  useLayoutEffect(() => {
    if (PUB_MODE && isRoomCode(code) && getRoomSession(code)?.mode === 'pub') {
      setLocation(`/room/${code}`, { replace: true });
    }
  }, [code, setLocation]);

  const joinRoomMutation = useMutation({
    mutationFn: async (
      joiningNickname: string
    ): Promise<{ playerId: string; token: string; mode?: RoomMode }> => {
      if (pubCodeRef.current !== code) {
        try {
          const { playerId, token } = await joinTurnsRoom(code, joiningNickname);
          return { playerId, token };
        } catch (error) {
          const isPubRoom = error instanceof JoinRoomError && error.roomMode === 'pub';
          if (!PUB_MODE || !isPubRoom) throw error;
          pubCodeRef.current = code;
        }
      }
      const { playerId, token } = await joinPubRoom(code, joiningNickname);
      return { playerId, token, mode: 'pub' };
    },
    onSuccess: (player) => {
      saveRoomSession({ code, ...player });
      setLocation(`/room/${code}`);
    },
    onError: (error: Error) => {
      toast.error(error.message || 'Failed to join room. Please try again.');
    },
  });

  const trimmedNickname = nickname.trim();
  const isNicknameValid = trimmedNickname.length > 0;
  const isCodeValid = isRoomCode(code);

  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setCode(e.target.value.toUpperCase());
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isCodeValid || !isNicknameValid || joinRoomMutation.isPending) return;

    joinRoomMutation.mutate(trimmedNickname);
  };

  return {
    code,
    handleCodeChange,
    isCodeValid,
    isPrefilled,
    // Show the "filled in from your invite" hint until the player edits the code.
    showInviteHint: isPrefilled && code === initialCode,
    nickname,
    setNickname,
    isNicknameValid,
    handleSubmit,
    isJoining: joinRoomMutation.isPending,
    goHome: () => setLocation('/'),
  };
}
