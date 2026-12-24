import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useParams } from 'wouter';
import { AnimatePresence, motion } from 'framer-motion';
import { QUESTIONS_PER_TEAM_ROTATION } from '@shared/lib/answers';

import { FinalResults } from '@/components/room/FinalResults';
import { DisputeVoteView } from '@/components/room/DisputeVoteView';
import { LeaveConfirmModal } from '@/components/room/LeaveConfirmModal';
import { LeaveGameButton } from '@/components/room/LeaveGameButton';
import { Lobby } from '@/components/room/Lobby';
import { PlayerRoster } from '@/components/room/PlayerRoster';
import { QuestionView } from '@/components/room/QuestionView';
import { RevealView } from '@/components/room/RevealView';
import { RoomAbandoned } from '@/components/room/RoomAbandoned';
import { RoundScore } from '@/components/room/RoundScore';
import { TurnHandoff } from '@/components/room/TurnHandoff';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { useRoom } from '@/hooks/use-room';
import { useAuth } from '@/hooks/use-auth';
import { useRecordRoomQuestion } from '@/hooks/use-record-room-question';
import { lazyPage } from '@/lib/lazy-page';
import { clearRoomSession, getRoomSession, type RoomSession } from '@/lib/room-session';
import { PIXEL_UI } from '@/lib/featureFlags';
import type { RoomPlayerSnapshot } from '@shared/models/rooms';

// The pixel room (STE-128) loads as its own chunk, only with VITE_PIXEL_UI on.
const PixelRoom = lazy(() => import('@/components/room/PixelRoom'));

// Pub mode (STE-339) has its own screens and live stream, whichever UI is on.
const PubRoom = lazyPage(() => import('@/components/pub/PubRoom'));

export default function Room() {
  const { code } = useParams<{ code: string }>();
  const [, setLocation] = useLocation();
  const session = useMemo(() => getRoomSession(code), [code]);

  useEffect(() => {
    if (!session) {
      setLocation('/');
    }
  }, [session, setLocation]);

  if (!session) {
    return null;
  }

  if (session.mode === 'pub') {
    return (
      <Suspense fallback={<div className="min-h-screen bg-[#4aa3f7]" />}>
        <PubRoom key={code} code={code} session={session} />
      </Suspense>
    );
  }

  return <TurnsRoom code={code} session={session} />;
}

function TurnsRoom({ code, session }: { code: string; session: RoomSession }) {
  const [, setLocation] = useLocation();
  const room = useRoom(code);
  const {
    snapshot,
    isLoading,
    isDisconnected,
    error,
    start,
    answer,
    advance,
    continueRound,
    skip,
    end,
    leave,
    awardDispute,
    submitDispute,
    castDisputeVote,
    cancelDisputeVote,
    refetch,
  } = room;
  const { isAuthenticated, isLoading: authLoading } = useAuth();

  const [handoffPlayer, setHandoffPlayer] = useState<RoomPlayerSnapshot | null>(null);
  const [showLeaveModal, setShowLeaveModal] = useState(false);
  const prevActivePlayerRef = useRef<string | null>(null);

  useRecordRoomQuestion(snapshot?.currentQuestion?.id, isAuthenticated, authLoading);

  // Only surface the interstitial for a genuine handoff (an active-player
  // change while already mid-game) — skip the very first turn assignment.
  useEffect(() => {
    if (!snapshot) return;
    const prevActivePlayerId = prevActivePlayerRef.current;
    prevActivePlayerRef.current = snapshot.activePlayerId;

    if (snapshot.phase !== 'QUESTION') return;
    if (prevActivePlayerId === null || prevActivePlayerId === snapshot.activePlayerId) return;

    const player = snapshot.players.find((p) => p.id === snapshot.activePlayerId);
    if (player) setHandoffPlayer(player);
  }, [snapshot]);

  const handleDismissHandoff = useCallback(() => setHandoffPlayer(null), []);

  const handleLeaveConfirm = useCallback(() => {
    leave.mutate(undefined, {
      onSuccess: () => {
        clearRoomSession(code);
        setLocation('/');
      },
      onError: () => {
        setShowLeaveModal(false);
      },
    });
  }, [leave, code, setLocation]);

  if (PIXEL_UI) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-[#4aa3f7]" />}>
        <PixelRoom
          room={room}
          session={session}
          handoffPlayer={handoffPlayer}
          onDismissHandoff={handleDismissHandoff}
          showLeaveModal={showLeaveModal}
          setShowLeaveModal={setShowLeaveModal}
          onLeaveConfirm={handleLeaveConfirm}
        />
      </Suspense>
    );
  }

  if (isLoading && !snapshot) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-4">
        <Spinner className="size-8" />
      </div>
    );
  }

  if (error && !snapshot) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-4">
        <Card className="w-full max-w-md border-white/10 bg-white/5 backdrop-blur-md">
          <CardHeader>
            <CardTitle>Something went wrong</CardTitle>
            <CardDescription>{error.message}</CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  if (!snapshot) {
    return null;
  }

  if (snapshot.status === 'abandoned') {
    return <RoomAbandoned snapshot={snapshot} />;
  }

  const showProgress =
    snapshot.phase === 'QUESTION' ||
    snapshot.phase === 'REVEAL' ||
    snapshot.phase === 'DISPUTE_VOTE';
  const activePlayerCount = snapshot.players.filter((player) => !player.leftAt).length;
  const totalQuestions = snapshot.numRounds * activePlayerCount * QUESTIONS_PER_TEAM_ROTATION;
  const progressPercent =
    totalQuestions > 0
      ? Math.min(100, Math.max(0, (snapshot.currentQuestionIndex / totalQuestions) * 100))
      : null;

  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-4 gap-4">
      {showProgress &&
        (progressPercent !== null ? (
          <div
            className="fixed top-0 left-0 w-full h-2 bg-white/5 z-30"
            data-testid="multiplayer-progress-bar"
          >
            <motion.div
              className="h-full bg-primary"
              initial={{ width: '0%' }}
              animate={{ width: `${progressPercent}%` }}
            />
          </div>
        ) : (
          <p
            className="fixed top-2 left-1/2 -translate-x-1/2 text-xs text-muted-foreground"
            data-testid="text-question-counter"
          >
            Question {snapshot.currentQuestionIndex + 1}
          </p>
        ))}

      {isDisconnected && (
        <div
          className={`fixed left-0 w-full z-40 py-2 text-center text-sm font-medium bg-yellow-500/90 text-black ${
            showProgress ? 'top-2' : 'top-0'
          }`}
          data-testid="text-disconnected"
          aria-live="polite"
        >
          Connection lost. Reconnecting…
        </div>
      )}

      {snapshot.phase !== 'LOBBY' && snapshot.phase !== 'GAME_OVER' && (
        <LeaveGameButton onClick={() => setShowLeaveModal(true)} isPending={leave.isPending} />
      )}

      {showLeaveModal && snapshot && (
        <LeaveConfirmModal
          snapshot={snapshot}
          currentPlayerId={session.playerId}
          isPending={leave.isPending}
          onConfirm={handleLeaveConfirm}
          onCancel={() => setShowLeaveModal(false)}
        />
      )}

      {snapshot.phase === 'LOBBY' && (
        <Lobby
          snapshot={snapshot}
          currentPlayerId={session.playerId}
          start={start}
          end={end}
          leave={leave}
        />
      )}

      {snapshot.phase !== 'LOBBY' && (
        <div className="w-full max-w-lg space-y-4">
          <Card className="border-white/10 bg-white/5 backdrop-blur-md">
            <CardContent className="pt-4">
              <PlayerRoster
                players={snapshot.players}
                currentPlayerId={session.playerId}
                activePlayerId={snapshot.activePlayerId}
              />
            </CardContent>
          </Card>

          {snapshot.phase === 'QUESTION' && (
            <QuestionView
              snapshot={snapshot}
              currentPlayerId={session.playerId}
              answer={answer}
              skip={skip}
              refetch={refetch}
            />
          )}

          {snapshot.phase === 'REVEAL' && (
            <RevealView
              snapshot={snapshot}
              currentPlayerId={session.playerId}
              advance={advance}
              awardDispute={awardDispute}
              submitDispute={submitDispute}
              refetch={refetch}
            />
          )}

          {snapshot.phase === 'DISPUTE_VOTE' && (
            <DisputeVoteView
              snapshot={snapshot}
              currentPlayerId={session.playerId}
              castDisputeVote={castDisputeVote}
              cancelDisputeVote={cancelDisputeVote}
              refetch={refetch}
            />
          )}

          {snapshot.phase === 'ROUND_SCORE' && (
            <RoundScore
              snapshot={snapshot}
              currentPlayerId={session.playerId}
              continueRound={continueRound}
              refetch={refetch}
            />
          )}

          {snapshot.phase === 'GAME_OVER' && (
            <FinalResults snapshot={snapshot} currentPlayerId={session.playerId} />
          )}
        </div>
      )}

      <AnimatePresence>
        {handoffPlayer && (
          <TurnHandoff nickname={handoffPlayer.nickname} onDismiss={handleDismissHandoff} />
        )}
      </AnimatePresence>
    </div>
  );
}
