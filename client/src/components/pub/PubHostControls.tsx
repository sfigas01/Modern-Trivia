import { useState } from 'react';
import type { PubSnapshot } from '@shared/models/pub';

import type { UsePubRoomResult } from '@/hooks/use-pub-room';
import { PixelButton, PixelFrame } from '@/components/pixel/Pixel';
import { PixelDialog } from '@/components/pixel/Game';
import { PubPlayers } from './PubPlayers';
import { nicknamesOf } from './pub-format';

export type InGamePubSnapshot = Extract<PubSnapshot, { questionIndex: number }>;

interface PubHostControlsProps {
  room: UsePubRoomResult;
  snapshot: InGamePubSnapshot;
}

/** Pause and skip while something is counting down, or the way on from the reveal. */
function MoveButtons({ room, snapshot }: PubHostControlsProps) {
  const { pause, skip } = room;
  // Naming the step stops a late tap from skipping the one after it.
  const moveOn = () => skip.mutate({ step: snapshot.step, questionIndex: snapshot.questionIndex });

  if (snapshot.step === 'REVEAL') {
    const isLast = snapshot.questionIndex + 1 === snapshot.questionCount;
    return (
      <PixelButton variant="green" disabled={skip.isPending} onClick={moveOn}>
        {isLast ? 'Final results' : 'Next'}
      </PixelButton>
    );
  }

  const { paused } = snapshot.timer;
  return (
    <>
      <PixelButton
        variant={paused ? 'green' : 'stone'}
        size="sm"
        disabled={pause.isPending}
        onClick={() => pause.mutate({ paused: !paused })}
      >
        {paused ? 'Resume' : 'Pause'}
      </PixelButton>
      <PixelButton variant="stone" size="sm" disabled={skip.isPending} onClick={moveOn}>
        Skip
      </PixelButton>
    </>
  );
}

/** The host's row of buttons, on every screen where they aren't typing. */
export function PubHostBar({
  onOpenMenu,
  ...props
}: PubHostControlsProps & { onOpenMenu: () => void }) {
  return (
    <div className="tc-pub-host" role="group" aria-label="Host controls">
      <MoveButtons {...props} />
      <PixelButton variant="stone" size="sm" onClick={onOpenMenu}>
        More
      </PixelButton>
    </div>
  );
}

export function PubEndButton({
  end,
  label,
  confirmLabel,
}: {
  end: UsePubRoomResult['end'];
  label: string;
  confirmLabel: string;
}) {
  const [isConfirming, setIsConfirming] = useState(false);
  return (
    <PixelButton
      variant={isConfirming ? 'red' : 'stone'}
      block
      disabled={end.isPending}
      onClick={() => {
        if (!isConfirming) return setIsConfirming(true);
        setIsConfirming(false);
        end.mutate({});
      }}
    >
      {isConfirming ? confirmLabel : label}
    </PixelButton>
  );
}

export function PubHostMenu({ onClose, ...props }: PubHostControlsProps & { onClose: () => void }) {
  const { room, snapshot } = props;
  return (
    <PixelDialog open onOpenChange={(open) => !open && onClose()} title="Host controls">
      <div className="tc-pub-host">
        <MoveButtons {...props} />
      </div>
      <PubPlayers
        players={snapshot.players}
        viewerId={snapshot.viewer?.playerId}
        removePlayer={room.removePlayer}
      />
      <PubEndButton end={room.end} label="End game" confirmLabel="End it for everyone?" />
      <PixelButton variant="magenta" block onClick={onClose}>
        Back to game
      </PixelButton>
    </PixelDialog>
  );
}

/** At the reveal, wrong answers grouped so the host can accept one for everyone. */
export function PubWrongAnswers({
  snapshot,
  acceptAnswer,
}: {
  snapshot: Extract<PubSnapshot, { step: 'REVEAL' }>;
  acceptAnswer: UsePubRoomResult['acceptAnswer'];
}) {
  const groups = snapshot.wrongAnswerGroups;
  if (!groups?.length) return null;

  return (
    <PixelFrame title="Accept an answer?" testId="pub-wrong-answers">
      <p className="tc-hint">
        Marked wrong but close enough? Everyone who typed it gets their points.
      </p>
      <ul className="tc-stack tc-roster">
        {groups.map((group) => (
          <li key={group.answer} className="tc-sub tc-player">
            <span className="tc-pub-wrong">
              {group.answer}
              <span className="tc-player__note">
                {nicknamesOf(group.playerIds, snapshot.players)}
              </span>
            </span>
            <PixelButton
              variant="green"
              size="sm"
              disabled={acceptAnswer.isPending}
              aria-label={`Accept ${group.answer}`}
              onClick={() =>
                acceptAnswer.mutate({ questionId: snapshot.question.id, answer: group.answer })
              }
            >
              Accept
            </PixelButton>
          </li>
        ))}
      </ul>
    </PixelFrame>
  );
}
