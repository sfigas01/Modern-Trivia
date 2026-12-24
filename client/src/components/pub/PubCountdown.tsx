import type { PubTimer } from '@shared/models/pub';

import { useCountdown } from './use-countdown';

/** The time bar with a label, for example "18 seconds left". */
export function PubTimeBar({
  timer,
  remainingMs,
  label,
}: {
  timer: PubTimer;
  remainingMs: number;
  label: (seconds: number) => string;
}) {
  const seconds = Math.ceil(remainingMs / 1000);
  return (
    <div className="tc-pub-time" role="timer">
      <p className="tc-pub-time__label" data-testid="text-pub-countdown">
        {timer.paused ? 'Paused by the host' : label(seconds)}
      </p>
      <div className="tc-pub-time__track" aria-hidden="true">
        <div
          className="tc-pub-time__fill"
          style={{ width: `${Math.min(remainingMs / timer.durationMs, 1) * 100}%` }}
        />
      </div>
    </div>
  );
}

export function PubCountdown({
  timer,
  receivedAt,
  label,
}: {
  timer: PubTimer;
  receivedAt: number;
  label: (seconds: number) => string;
}) {
  const remainingMs = useCountdown(timer, receivedAt);
  return <PubTimeBar timer={timer} remainingMs={remainingMs} label={label} />;
}
