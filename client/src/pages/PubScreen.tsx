import type { CSSProperties, ReactNode } from 'react';
import { useParams } from 'wouter';
import {
  PUB_MAX_PLAYERS,
  type PubSnapshot,
  type PubStanding,
  type PubTimer,
} from '@shared/models/pub';

import { PixelChip, PixelLoading } from '@/components/pixel/Game';
import { PixelFrame } from '@/components/pixel/Pixel';
import { PubCountdown } from '@/components/pub/PubCountdown';
import { PubPlayers } from '@/components/pub/PubPlayers';
import { PubQr } from '@/components/pub/PubQr';
import { PubStandings } from '@/components/pub/PubStandings';
import { categoriesLabel, nicknamesOf, plural, winnerLabel } from '@/components/pub/pub-format';
import { usePubStream } from '@/hooks/use-pub-room';
import { isRoomCode } from '@/lib/room-code';
import '@/components/pub/pub.css';
import '@/components/pub/pub-screen.css';

// Pub mode's shared screen, for a laptop or TV (STE-340). It only shows the game:
// it has no player token, so it could not change anything if it tried.

type SnapshotFor<S extends PubSnapshot['step']> = Extract<PubSnapshot, { step: S }>;

const COUNTDOWN_LABELS: Record<
  Extract<PubSnapshot, { timer: PubTimer }>['step'],
  (seconds: number) => string
> = {
  GET_READY: (seconds) => (seconds > 0 ? `Answer in ${seconds}` : 'Here it comes…'),
  QUESTION: (seconds) => (seconds > 0 ? `${plural(seconds, 'second')} left` : 'Time’s up'),
  LEADERBOARD: (seconds) => (seconds > 0 ? `Moving on in ${seconds}` : 'Moving on…'),
};

export default function PubScreen() {
  const params = useParams<{ code: string }>();
  // People type this address by hand, so accept a lower-case code.
  const code = params.code.toUpperCase();
  if (!isRoomCode(code)) {
    return <Message title="Check the address">“{code}” isn’t a room code.</Message>;
  }
  return <LiveScreen key={code} code={code} />;
}

function LiveScreen({ code }: { code: string }) {
  const { received, isReconnecting, refusal } = usePubStream(code, null);
  const snapshot = received?.snapshot;

  // Final results stay up even after the room itself has expired.
  if (refusal && snapshot?.step !== 'FINAL_RESULTS') {
    return (
      <Message title="Game unavailable">
        {refusal.status === 404 ? `There is no open room ${code}.` : refusal.message}
      </Message>
    );
  }

  if (!snapshot) {
    return (
      <Stage>
        <PixelLoading
          label={isReconnecting ? 'Can’t reach the game. Trying again…' : 'Opening the game…'}
        />
      </Stage>
    );
  }

  return (
    <Stage>
      {isReconnecting && !refusal && (
        <div className="tc-banner" role="status" data-testid="text-disconnected">
          Reconnecting…
        </div>
      )}
      {'questionIndex' in snapshot && (
        <header className="tc-tv__top">
          <div className="tc-tv__progress">
            <p className="tc-tv__count">
              Question {snapshot.questionIndex + 1} of {snapshot.questionCount}
            </p>
            {'timer' in snapshot && (
              <PubCountdown
                timer={snapshot.timer}
                receivedAt={received.receivedAt}
                label={COUNTDOWN_LABELS[snapshot.step]}
              />
            )}
          </div>
          <JoinCard code={snapshot.code} />
        </header>
      )}
      {snapshot.step === 'LOBBY' && <Lobby snapshot={snapshot} />}
      {(snapshot.step === 'GET_READY' || snapshot.step === 'QUESTION') && (
        <Question snapshot={snapshot} />
      )}
      {snapshot.step === 'REVEAL' && <Reveal snapshot={snapshot} />}
      {snapshot.step === 'LEADERBOARD' && <Leaderboard snapshot={snapshot} />}
      {snapshot.step === 'FINAL_RESULTS' && <FinalResults snapshot={snapshot} />}
    </Stage>
  );
}

function Stage({ children }: { children: ReactNode }) {
  return (
    <div className="tc-screen">
      <div className="tc-world" aria-hidden="true" />
      <main className="tc-tv">{children}</main>
    </div>
  );
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Stage>
      <div className="tc-tv__center">
        <PixelFrame title={title} testId="pub-screen-message">
          <p className="tc-tv__text">{children}</p>
        </PixelFrame>
      </div>
    </Stage>
  );
}

/** Stays up during the game, because people can join at any point. */
function JoinCard({ code }: { code: string }) {
  return (
    <aside className="tc-frame tc-tv__join">
      <PubQr code={code} />
      <div>
        <p className="tc-tv__text">Join in with code</p>
        <p className="tc-room-code">{code}</p>
      </div>
    </aside>
  );
}

function Lobby({ snapshot }: { snapshot: SnapshotFor<'LOBBY'> }) {
  const { code, players, questionCount } = snapshot;
  return (
    <div className="tc-tv__split tc-tv__split--lobby">
      <PixelFrame title="Scan to join">
        <PubQr code={code} />
        <p className="tc-tv__text">or enter this code at {window.location.host}/join</p>
        <p className="tc-room-code">{code}</p>
        <p className="tc-tv__text">
          {questionCount} questions · {categoriesLabel(snapshot.categories)}
        </p>
      </PixelFrame>
      <PixelFrame title={`Players (${players.length}/${PUB_MAX_PLAYERS})`}>
        {players.length > 0 ? (
          <Columns count={players.length}>
            <PubPlayers players={players} />
          </Columns>
        ) : (
          <p className="tc-tv__text">Nobody has joined yet</p>
        )}
      </PixelFrame>
    </div>
  );
}

/** Shown with time to read it first, then while people answer. */
function Question({ snapshot }: { snapshot: SnapshotFor<'GET_READY' | 'QUESTION'> }) {
  const { players, question } = snapshot;
  return (
    <>
      <section className="tc-frame tc-tv__question" aria-label="Question">
        <div className="tc-chips">
          <PixelChip>{question.category}</PixelChip>
          <PixelChip tone={question.difficulty.toLowerCase() as 'easy' | 'medium' | 'hard'}>
            {question.difficulty}
          </PixelChip>
          <PixelChip tone="magenta">Up to {question.maxPoints} points</PixelChip>
        </div>
        <h1 className="tc-tv__question-text" data-size={textSize(question.question, 110, 220)}>
          {question.question}
        </h1>
      </section>
      {snapshot.step === 'QUESTION' ? (
        <p className="tc-tagline" data-testid="pub-screen-answered">
          {snapshot.answeredCount} of {players.length} have answered
        </p>
      ) : (
        <p className="tc-tagline">Read the question. Answering opens soon.</p>
      )}
    </>
  );
}

function Reveal({ snapshot }: { snapshot: SnapshotFor<'REVEAL'> }) {
  const { correctPlayerIds, players, question, top } = snapshot;
  return (
    <div className="tc-tv__split">
      <div className="tc-tv__answer">
        <div className="tc-sub tc-tv__asked">
          <p>{question.question}</p>
        </div>
        <div className="tc-verdict tc-verdict--answer">
          <div className="tc-tv__answer-top">
            <p className="tc-verdict__label">Correct answer</p>
            <p className="tc-tv__text">
              {correctPlayerIds.length} of {players.length} got it right
            </p>
          </div>
          <p
            className="tc-verdict__answer tc-verdict__answer--gold"
            data-size={textSize(question.answer, 25, 45)}
          >
            {question.answer}
          </p>
        </div>
        <div className="tc-parchment" data-size={textSize(question.explanation, 140, 220)}>
          <p>{question.explanation}</p>
        </div>
      </div>
      <div className="tc-tv__answer">
        {correctPlayerIds.length > 0 && (
          <div className="tc-sub tc-tv__correct" data-testid="pub-correct-players">
            <p>Got it right: {nicknamesOf(correctPlayerIds, players)}</p>
          </div>
        )}
        <Standings title={`Top ${top.length}`} standings={top} />
      </div>
    </div>
  );
}

function Leaderboard({ snapshot }: { snapshot: SnapshotFor<'LEADERBOARD'> }) {
  const { questionCount, questionIndex, top } = snapshot;
  return (
    <>
      <Standings title={`Top ${top.length}`} standings={top} />
      <p className="tc-tagline">{plural(questionCount - questionIndex - 1, 'question')} to go</p>
    </>
  );
}

function FinalResults({ snapshot }: { snapshot: SnapshotFor<'FINAL_RESULTS'> }) {
  const { standings } = snapshot;
  return (
    <>
      <h1 className="tc-game-over tc-tv__winner" data-testid="pub-winner">
        {winnerLabel(standings)}
      </h1>
      {standings.length > 0 && <Standings title="Final Scores" standings={standings} />}
    </>
  );
}

function Standings({ title, standings }: { title: string; standings: PubStanding[] }) {
  return (
    <PixelFrame title={title}>
      <Columns count={standings.length}>
        <PubStandings standings={standings} />
      </Columns>
    </PixelFrame>
  );
}

/** One column for up to five names, two for more, reading down and then across. */
function Columns({ count, children }: { count: number; children: ReactNode }) {
  const rows = count > 5 ? Math.ceil(count / 2) : count;
  return (
    <div className="tc-tv__columns" style={{ '--rows': rows } as CSSProperties}>
      {children}
    </div>
  );
}

/** Nobody can scroll a TV, so long text gets smaller instead. */
function textSize(text: string, large: number, medium: number): 'l' | 'm' | 's' {
  if (text.length <= large) return 'l';
  return text.length <= medium ? 'm' : 's';
}
