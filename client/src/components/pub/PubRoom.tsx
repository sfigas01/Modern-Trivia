import { useEffect, useState } from 'react';
import { Link } from 'wouter';

import { useAuth } from '@/hooks/use-auth';
import { usePubRoom } from '@/hooks/use-pub-room';
import { useRecordRoomQuestion } from '@/hooks/use-record-room-question';
import type { RoomActionError } from '@/hooks/use-room';
import { clearRoomSession, type RoomSession } from '@/lib/room-session';
import {
  PixelFrame,
  PixelPageHeader,
  PixelScreen,
  pixelButtonClass,
} from '@/components/pixel/Pixel';
import { PixelLoading } from '@/components/pixel/Game';
import { PubExit } from './PubExit';
import { PubHostBar, PubHostMenu } from './PubHostControls';
import { PubQuestion } from './PubQuestion';
import { PubFinalResults, PubGetReady, PubLeaderboard, PubLobby, PubReveal } from './PubSteps';
import './pub.css';

/** A pub mode game on a phone (STE-339). Room.tsx shows it for pub sessions. */
export default function PubRoom({ code, session }: { code: string; session: RoomSession }) {
  const room = usePubRoom(session);
  const { received, isReconnecting, refusal } = room;
  const snapshot = received?.snapshot;
  const [isHostMenuOpen, setIsHostMenuOpen] = useState(false);

  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const shownQuestionId =
    snapshot?.step === 'QUESTION' || snapshot?.step === 'REVEAL' ? snapshot.question.id : null;
  useRecordRoomQuestion(shownQuestionId, isAuthenticated, authLoading);

  // Removed from the game, or the room is gone: this session can't be used again.
  const isSessionOver = refusal?.status === 401 || refusal?.status === 404;
  useEffect(() => {
    if (isSessionOver) clearRoomSession(code);
  }, [isSessionOver, code]);

  // Each step is a new screen, so don't open it part-way down.
  const step = snapshot?.step;
  useEffect(() => {
    // Some browsers return a promise here, which an effect must not return.
    window.scrollTo(0, 0);
  }, [step]);

  // Final results stay up even after the room itself has expired.
  if (refusal && snapshot?.step !== 'FINAL_RESULTS') {
    return <PubRefused code={code} error={refusal} />;
  }

  if (!snapshot) {
    return (
      <PixelScreen>
        <PixelLoading
          label={isReconnecting ? 'Can’t reach the game. Trying again…' : 'Joining the game…'}
        />
      </PixelScreen>
    );
  }

  const banner = isReconnecting && (
    <div className="tc-banner" role="status" data-testid="text-disconnected">
      Connection lost. Reconnecting…
    </div>
  );
  const { receivedAt } = received;
  const isHost = snapshot.viewer?.isHost === true;
  const exit = <PubExit isHost={isHost} end={room.end} />;
  const timedSnapshot = 'timer' in snapshot ? snapshot : null;

  return (
    <PixelScreen>
      {snapshot.step === 'QUESTION' ? (
        <PubQuestion
          key={snapshot.question.id}
          room={room}
          snapshot={snapshot}
          receivedAt={receivedAt}
          banner={banner}
          exit={exit}
          onOpenHostMenu={() => setIsHostMenuOpen(true)}
        />
      ) : (
        <>
          {banner}
          {snapshot.step !== 'FINAL_RESULTS' && <div className="tc-pub-exit">{exit}</div>}
          {snapshot.step === 'LOBBY' && <PubLobby room={room} snapshot={snapshot} />}
          {snapshot.step === 'GET_READY' && (
            <PubGetReady snapshot={snapshot} receivedAt={receivedAt} />
          )}
          {snapshot.step === 'REVEAL' && (
            <PubReveal room={room} snapshot={snapshot} receivedAt={receivedAt} />
          )}
          {snapshot.step === 'LEADERBOARD' && (
            <PubLeaderboard snapshot={snapshot} receivedAt={receivedAt} />
          )}
          {snapshot.step === 'FINAL_RESULTS' && <PubFinalResults snapshot={snapshot} />}
          {isHost && timedSnapshot && (
            <PubHostBar
              room={room}
              snapshot={timedSnapshot}
              onOpenMenu={() => setIsHostMenuOpen(true)}
            />
          )}
        </>
      )}

      {isHost && timedSnapshot && isHostMenuOpen && (
        <PubHostMenu
          room={room}
          snapshot={timedSnapshot}
          onClose={() => setIsHostMenuOpen(false)}
        />
      )}
    </PixelScreen>
  );
}

function PubRefused({ code, error }: { code: string; error: RoomActionError }) {
  const isRemoved = error.status === 401;
  const message = isRemoved
    ? 'The host may have removed you. You can join again with a different nickname.'
    : error.status === 404
      ? 'This room has closed.'
      : error.message;
  return (
    <PixelScreen>
      <PixelPageHeader title="Pub Game" />
      <PixelFrame
        title={isRemoved ? 'You’re no longer in this game' : 'Game unavailable'}
        testId="pub-refused"
      >
        <p className="tc-hint">{message}</p>
      </PixelFrame>
      {isRemoved && (
        <Link
          href={`/join/${code}`}
          className={pixelButtonClass({ variant: 'magenta', size: 'lg', block: true })}
        >
          Join Again
        </Link>
      )}
      <Link href="/" className={pixelButtonClass({ variant: 'coin', size: 'lg', block: true })}>
        Back to Home
      </Link>
    </PixelScreen>
  );
}
