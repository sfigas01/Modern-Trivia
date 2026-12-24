import { toast } from 'sonner';
import { useLocation } from 'wouter';
import { PUB_MAX_PLAYERS, type PubSnapshot } from '@shared/models/pub';

import type { UsePubRoomResult } from '@/hooks/use-pub-room';
import { getGuestSeenIds } from '@/lib/guest-seen';
import { clearRoomSession } from '@/lib/room-session';
import {
  PixelBusy,
  PixelButton,
  PixelFrame,
  PixelPageHeader,
  pixelButtonClass,
} from '@/components/pixel/Pixel';
import { PixelChip, PixelFactCard, PixelQuestionCard } from '@/components/pixel/Game';
import { PubCountdown } from './PubCountdown';
import { PubEndButton, PubWrongAnswers } from './PubHostControls';
import { PubPlayers } from './PubPlayers';
import { PubQr } from './PubQr';
import { PubMyRank, PubStandings } from './PubStandings';
import { categoriesLabel, ordinal, plural, winnerLabel } from './pub-format';

// Every pub mode phone screen except the question itself (PubQuestion.tsx).

const MIN_PLAYERS = 2;

type SnapshotFor<S extends PubSnapshot['step']> = Extract<PubSnapshot, { step: S }>;

interface StepProps<S extends PubSnapshot['step']> {
  room: UsePubRoomResult;
  snapshot: SnapshotFor<S>;
  receivedAt: number;
}

export function PubLobby({ room, snapshot }: Omit<StepProps<'LOBBY'>, 'receivedAt'>) {
  const { code, players, viewer } = snapshot;
  const { start, end } = room;
  const canStart = players.length >= MIN_PLAYERS;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/join/${code}`);
      toast.success('Join link copied');
    } catch {
      toast.error('Couldn’t copy the link. Share the room code instead.');
    }
  }

  return (
    <>
      <PixelPageHeader title="Pub Game" />

      {viewer?.isHost ? (
        <div className="tc-stack">
          <PixelButton
            variant="red"
            size="lg"
            block
            disabled={!canStart || start.isPending}
            onClick={() => start.mutate({ excludeQuestionIds: getGuestSeenIds() })}
            data-testid="button-pub-start"
          >
            {start.isPending ? (
              <>
                <PixelBusy />
                Starting…
              </>
            ) : (
              'Start Game'
            )}
          </PixelButton>
          {!canStart && <p className="tc-tagline">Need at least {MIN_PLAYERS} players</p>}
        </div>
      ) : (
        <p className="tc-tagline" role="status">
          You’re in! Waiting for the host to start…
        </p>
      )}

      <PixelFrame title="Room Code">
        <p className="tc-room-code">{code}</p>
        <PubQr code={code} />
        <PixelButton variant="magenta" block onClick={copyLink}>
          Copy Join Link
        </PixelButton>
        <p className="tc-hint tc-pub-center">
          {snapshot.questionCount} questions · {categoriesLabel(snapshot.categories)}
        </p>
      </PixelFrame>

      {viewer?.isHost && (
        <PixelFrame title="Got a laptop or TV?">
          <p className="tc-hint tc-pub-center">
            Show the questions and scores on a big screen. Open this address on it:
          </p>
          <p className="tc-pub-address">
            {window.location.host}/room/{code}/screen
          </p>
          <a
            href={`/room/${code}/screen`}
            target="_blank"
            rel="noopener"
            className={pixelButtonClass({ variant: 'stone', block: true })}
          >
            Open It Here
          </a>
        </PixelFrame>
      )}

      <PixelFrame title={`Players (${players.length}/${PUB_MAX_PLAYERS})`}>
        {players.length > 0 ? (
          <PubPlayers
            players={players}
            viewerId={viewer?.playerId}
            removePlayer={viewer?.isHost ? room.removePlayer : undefined}
          />
        ) : (
          <p className="tc-hint tc-pub-center">Nobody has joined yet</p>
        )}
      </PixelFrame>

      {viewer?.isHost && (
        <PubEndButton end={end} label="Close Room" confirmLabel="Close it for everyone?" />
      )}
    </>
  );
}

export function PubGetReady({ snapshot, receivedAt }: Omit<StepProps<'GET_READY'>, 'room'>) {
  const { question, questionIndex, questionCount } = snapshot;
  return (
    <div className="tc-pub-ready">
      <p className="tc-tagline">
        Question {questionIndex + 1} of {questionCount}
      </p>
      <h1 className="tc-game-over">Get ready</h1>
      <div className="tc-chips">
        <PixelChip>{question.category}</PixelChip>
        <PixelChip tone={question.difficulty.toLowerCase() as 'easy' | 'medium' | 'hard'}>
          {question.difficulty}
        </PixelChip>
        <PixelChip tone="magenta">Up to {question.maxPoints} points</PixelChip>
      </div>
      <PubCountdown
        timer={snapshot.timer}
        receivedAt={receivedAt}
        label={(seconds) => (seconds > 0 ? `Starts in ${seconds}` : 'Here it comes…')}
      />
    </div>
  );
}

function MyResult({ snapshot }: { snapshot: SnapshotFor<'REVEAL'> }) {
  const { myResult, myStanding, viewer } = snapshot;
  if (!viewer?.isPlaying) return null;

  const isCorrect = myResult?.verdict === 'CORRECT';
  const tone = !myResult ? 'pass' : isCorrect ? 'correct' : 'incorrect';
  return (
    <div className={`tc-verdict tc-verdict--${tone}`} role="status" data-testid="pub-my-result">
      <p className="tc-pub-result">
        {!myResult ? 'No answer' : isCorrect ? `Correct +${myResult.points}` : 'Not this time'}
      </p>
      {myResult && <p className="tc-verdict__answer">{myResult.submittedAnswer}</p>}
      {myResult && isCorrect && (
        <p className="tc-hint">Answered in {(myResult.answerMs / 1000).toFixed(1)} s</p>
      )}
      {myStanding && (
        <p className="tc-hint">
          You are {ordinal(myStanding.rank)} of {snapshot.players.length}
        </p>
      )}
    </div>
  );
}

export function PubReveal({ room, snapshot, receivedAt }: StepProps<'REVEAL'>) {
  const { question, correctCount, players, top, viewer } = snapshot;
  return (
    <>
      <PubCountdown
        timer={snapshot.timer}
        receivedAt={receivedAt}
        label={(seconds) => (seconds > 0 ? `Moving on in ${seconds}` : 'Moving on…')}
      />
      <MyResult snapshot={snapshot} />
      <div className="tc-verdict tc-verdict--answer">
        <p className="tc-verdict__label">Correct answer</p>
        <p className="tc-verdict__answer tc-verdict__answer--gold">{question.answer}</p>
        <p className="tc-hint">
          {correctCount} of {players.length} got it right
        </p>
      </div>
      <PubWrongAnswers snapshot={snapshot} acceptAnswer={room.acceptAnswer} />
      <PixelFactCard explanation={question.explanation} />
      <PixelQuestionCard
        category={question.category}
        difficulty={question.difficulty}
        question={question.question}
        size="md"
      />
      <PixelFrame title={`Top ${top.length}`}>
        <PubStandings standings={top} viewerId={viewer?.playerId} />
      </PixelFrame>
    </>
  );
}

export function PubLeaderboard({ snapshot, receivedAt }: Omit<StepProps<'LEADERBOARD'>, 'room'>) {
  const { myStanding, players, questionCount, questionIndex, top, viewer } = snapshot;
  const left = questionCount - questionIndex - 1;
  return (
    <>
      <PubCountdown
        timer={snapshot.timer}
        receivedAt={receivedAt}
        label={(seconds) => (seconds > 0 ? `Moving on in ${seconds}` : 'Moving on…')}
      />
      <p className="tc-tagline">{plural(left, 'question')} to go</p>
      {myStanding && <PubMyRank standing={myStanding} total={players.length} />}
      <PixelFrame title={`Top ${top.length}`}>
        <PubStandings standings={top} viewerId={viewer?.playerId} />
      </PixelFrame>
    </>
  );
}

export function PubFinalResults({ snapshot }: { snapshot: SnapshotFor<'FINAL_RESULTS'> }) {
  const [, setLocation] = useLocation();
  const { myStanding, standings, viewer } = snapshot;

  return (
    <>
      <header className="tc-pub-ready">
        <p className="tc-pill">Game Over</p>
        <h1 className="tc-game-over">Final Results</h1>
        <p className="tc-tagline" data-testid="pub-winner">
          {winnerLabel(standings)}
        </p>
      </header>
      {myStanding && standings.some(({ score }) => score > 0) && (
        <PubMyRank standing={myStanding} total={standings.length} />
      )}
      {standings.length > 0 && (
        <PixelFrame title="Final Scores">
          <PubStandings standings={standings} viewerId={viewer?.playerId} />
        </PixelFrame>
      )}
      <PixelButton
        variant="coin"
        size="lg"
        block
        onClick={() => {
          clearRoomSession(snapshot.code);
          setLocation('/');
        }}
      >
        Back to Home
      </PixelButton>
    </>
  );
}
