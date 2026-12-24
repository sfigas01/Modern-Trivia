import { useState } from 'react';
import { useLocation } from 'wouter';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  roomCategoriesSchema,
  roomRoundsSchema,
  type CreateRoomRequest,
  type CreateRoomResponse,
  type RoomMode,
  type ThemeSuggestResponse,
} from '@shared/models/rooms';
import {
  DEFAULT_PUB_QUESTION_COUNT,
  type CreatePubRoomRequest,
  type CreatePubRoomResponse,
  type PubQuestionCount,
} from '@shared/models/pub';

import { useGame } from '@/lib/store';
import { useCategoryCounts } from '@/hooks/use-category-counts';
import { saveRoomSession } from '@/lib/room-session';
import { getStableGuestSubjectId } from '@/lib/guest-subject';
import { PUB_MODE, THEME_ROUNDS } from '@/lib/featureFlags';

// Choices shown only with VITE_PUB_MODE on, shared by both layouts.
export const GAME_TYPES: { mode: RoomMode; label: string; hint: string }[] = [
  { mode: 'turns', label: 'Take turns', hint: 'Up to 4 players, one at a time' },
  { mode: 'pub', label: 'Pub mode', hint: 'Up to 20 players, all at once' },
];
export const HOST_ROLES: { plays: boolean; label: string; hint: string }[] = [
  { plays: true, label: 'Play too', hint: 'Answer along with everyone' },
  { plays: false, label: 'Just run it', hint: 'Only control the game' },
];

type CreateRoomInput =
  { mode: 'turns'; body: CreateRoomRequest } | { mode: 'pub'; body: CreatePubRoomRequest };

async function suggestThemeCategories(theme: string): Promise<ThemeSuggestResponse> {
  const res = await fetch('/api/theme/suggest', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ theme }),
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const data = await res.json();
      if (typeof data?.message === 'string') message = data.message;
    } catch {
      // no JSON body
    }
    throw new Error(message);
  }
  return res.json() as Promise<ThemeSuggestResponse>;
}

async function createRoom({
  mode,
  body,
}: CreateRoomInput): Promise<CreateRoomResponse | CreatePubRoomResponse> {
  const res = await fetch(mode === 'pub' ? '/api/rooms/pub' : '/api/rooms', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    let message = res.statusText;
    try {
      const data = await res.json();
      if (typeof data?.message === 'string') message = data.message;
    } catch {
      // response had no JSON body; fall back to statusText
    }
    throw new Error(message);
  }

  return res.json();
}

// State and handlers for the Host a Game screen, shared by the classic and
// pixel (VITE_PIXEL_UI) layouts.
export function useHostGame() {
  const [, setLocation] = useLocation();
  const { state, toggleCategory, setNumRounds } = useGame();
  const [nickname, setNickname] = useState('');
  const [opponentDisputeVotingEnabled, setOpponentDisputeVotingEnabled] = useState(false);
  const [theme, setTheme] = useState('');
  const [mode, setMode] = useState<RoomMode>('turns');
  const [questionCount, setQuestionCount] = useState<PubQuestionCount>(DEFAULT_PUB_QUESTION_COUNT);
  const [hostPlays, setHostPlays] = useState(true);
  const isPub = PUB_MODE && mode === 'pub';

  const categoryCounts = useCategoryCounts(state.questions);

  // Drive the selected-category set toward the suggestions using the existing
  // toggleCategory action, so no shared store change is needed (keeps this
  // additive for the STE-128 redesign).
  const applySuggestedCategories = (suggested: string[]) => {
    const target = new Set(suggested);
    for (const c of state.selectedCategories) {
      if (!target.has(c)) toggleCategory(c);
    }
    for (const c of suggested) {
      if (!state.selectedCategories.includes(c)) toggleCategory(c);
    }
  };

  const suggestMutation = useMutation({
    mutationFn: suggestThemeCategories,
    onSuccess: (response) => {
      applySuggestedCategories(response.categories);
      toast.success('Suggested categories applied — adjust them if you like.');
    },
    onError: (error: Error) => {
      toast.error(error.message || 'Could not suggest categories. Please try again.');
    },
  });

  const trimmedTheme = theme.trim();
  const isThemed = THEME_ROUNDS && trimmedTheme.length >= 2;
  const handleSuggest = () => {
    if (trimmedTheme.length < 2 || suggestMutation.isPending) return;
    suggestMutation.mutate(trimmedTheme);
  };

  const createRoomMutation = useMutation({
    mutationFn: createRoom,
    onSuccess: (response, { mode: createdMode }) => {
      saveRoomSession({
        code: response.code,
        playerId: response.playerId,
        token: response.token,
        ...(createdMode === 'pub' ? { mode: createdMode } : {}),
      });
      setLocation(`/room/${response.code}`);
    },
    onError: (error: Error) => {
      toast.error(error.message || 'Failed to create room. Please try again.');
    },
  });

  const trimmedNickname = nickname.trim();
  const isNicknameValid = trimmedNickname.length > 0;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isNicknameValid || createRoomMutation.isPending) return;

    const categoriesValue =
      state.selectedCategories.length === 0 ? ['All'] : state.selectedCategories;
    const categories = roomCategoriesSchema.safeParse(categoriesValue);

    if (isPub) {
      if (!categories.success) {
        toast.error('Invalid category selection. Please try again.');
        return;
      }
      createRoomMutation.mutate({
        mode: 'pub',
        body: { nickname: trimmedNickname, categories: categories.data, questionCount, hostPlays },
      });
      return;
    }

    const numRounds = roomRoundsSchema.safeParse(isThemed ? 5 : state.numRounds);
    if (!categories.success || !numRounds.success) {
      toast.error('Invalid category or rounds selection. Please try again.');
      return;
    }

    createRoomMutation.mutate({
      mode: 'turns',
      body: {
        nickname: trimmedNickname,
        categories: categories.data,
        numRounds: numRounds.data,
        opponentDisputeVotingEnabled,
        stableGuestSubjectId: getStableGuestSubjectId(),
        // Only sent when the feature is on and the host entered a theme; the
        // server ignores it when the flag is off.
        ...(isThemed ? { theme: trimmedTheme } : {}),
      },
    });
  };

  return {
    state,
    toggleCategory,
    setNumRounds,
    categoryCounts,
    nickname,
    setNickname,
    isNicknameValid,
    theme,
    setTheme,
    trimmedTheme,
    isThemed,
    handleSuggest,
    isSuggesting: suggestMutation.isPending,
    opponentDisputeVotingEnabled,
    setOpponentDisputeVotingEnabled,
    isPub,
    setMode,
    questionCount,
    setQuestionCount,
    hostPlays,
    setHostPlays,
    handleSubmit,
    isCreating: createRoomMutation.isPending,
    goHome: () => setLocation('/'),
  };
}
