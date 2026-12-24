import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PUB_MAX_ANSWER_LENGTH, type PubSnapshot } from '@shared/models/pub';

import type { UsePubRoomResult } from '@/hooks/use-pub-room';
import { PixelButton } from '@/components/pixel/Pixel';
import { PixelQuestionCard } from '@/components/pixel/Game';
import { PubTimeBar } from './PubCountdown';
import { PubHostBar } from './PubHostControls';
import { plural } from './pub-format';
import { useCountdown } from './use-countdown';
import { useVisibleArea } from './use-visible-area';

export interface PubQuestionProps {
  room: UsePubRoomResult;
  snapshot: Extract<PubSnapshot, { step: 'QUESTION' }>;
  receivedAt: number;
  banner: ReactNode;
  exit: ReactNode;
  onOpenHostMenu: () => void;
}

// Mount with the question's id as the key, so each question starts empty.
export function PubQuestion({
  room,
  snapshot,
  receivedAt,
  banner,
  exit,
  onOpenHostMenu,
}: PubQuestionProps) {
  const { answer } = room;
  const { question, timer, viewer } = snapshot;
  const [draft, setDraft] = useState('');
  const autoSentRef = useRef(false);
  const area = useVisibleArea();
  const remainingMs = useCountdown(timer, receivedAt);
  const isTimeUp = remainingMs === 0;

  // The reply to this phone's own answer can beat the stream.
  const sent = answer.isSuccess && answer.variables.questionId === question.id;
  const isLockedIn = sent || snapshot.lockedIn === true;
  const canAnswer = snapshot.lockedIn === false && !isLockedIn;
  const { isPending, mutate } = answer;

  // One send at a time: a second tap or Enter while sending does nothing.
  function submit() {
    if (!canAnswer || isPending || timer.paused || isTimeUp || !draft.trim()) return;
    mutate({ questionId: question.id, answer: draft.trim() });
  }

  // Time ran out: send whatever is typed, once. If a tap was still sending and
  // fails after zero, this is its second chance.
  useEffect(() => {
    if (!isTimeUp || timer.paused || !canAnswer || isPending || autoSentRef.current) return;
    if (!draft.trim()) return;
    autoSentRef.current = true;
    mutate({ questionId: question.id, answer: draft.trim() });
  }, [isTimeUp, timer.paused, canAnswer, isPending, draft, mutate, question.id]);

  return (
    <div className="tc-pub-play" style={{ top: area.top, height: area.height }}>
      {banner}
      <div className="tc-pub-play__top">
        <PubTimeBar
          timer={timer}
          remainingMs={remainingMs}
          label={(seconds) => (seconds > 0 ? `${plural(seconds, 'second')} left` : 'Time’s up')}
        />
        {viewer?.isHost && canAnswer && (
          <PixelButton variant="stone" size="sm" onClick={onOpenHostMenu}>
            Host
          </PixelButton>
        )}
        {exit}
      </div>

      <div className="tc-pub-play__question">
        <PixelQuestionCard
          category={question.category}
          difficulty={question.difficulty}
          question={question.question}
        />
      </div>

      {canAnswer ? (
        <form
          className="tc-pub-answer"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <label htmlFor="pub-answer" className="sr-only">
            Your answer
          </label>
          <input
            id="pub-answer"
            className="tc-field tc-field--answer"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={PUB_MAX_ANSWER_LENGTH}
            placeholder="Type your answer"
            autoFocus
            autoComplete="off"
            autoCorrect="off"
            enterKeyHint="send"
            readOnly={isPending}
            disabled={isTimeUp}
            data-testid="input-pub-answer"
          />
          <PixelButton
            type="submit"
            variant="magenta"
            disabled={isPending || timer.paused || isTimeUp || !draft.trim()}
            data-testid="button-pub-lock-in"
          >
            {isPending ? 'Sending…' : 'Lock in'}
          </PixelButton>
          <p className="tc-hint tc-pub-answer__note">One try, sent for you at zero.</p>
        </form>
      ) : (
        <div className="tc-frame tc-pub-locked" role="status" data-testid="pub-question-status">
          {isLockedIn && <p className="tc-pub-locked__title">Locked in</p>}
          {sent && <p className="tc-pub-locked__answer">{answer.variables.answer}</p>}
          {!isLockedIn && viewer?.isPlaying && (
            <p className="tc-hint">You’re in! You’ll play from the next question.</p>
          )}
          <p className="tc-hint">
            {snapshot.answeredCount} of {snapshot.players.length} have answered
          </p>
        </div>
      )}

      {viewer?.isHost && !canAnswer && (
        <PubHostBar room={room} snapshot={snapshot} onOpenMenu={onOpenHostMenu} />
      )}
    </div>
  );
}
