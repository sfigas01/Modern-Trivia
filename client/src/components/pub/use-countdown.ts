import { useEffect, useState } from 'react';
import type { PubTimer } from '@shared/models/pub';

const TICK_MS = 100;

/**
 * Milliseconds left on the current step. It counts down from the server's figure
 * using time elapsed since that arrived, so a phone set to the wrong time still
 * shows the right countdown.
 */
export function useCountdown(timer: PubTimer, receivedAt: number): number {
  const [now, setNow] = useState(() => performance.now());

  useEffect(() => {
    if (timer.paused) return;
    const tick = () => setNow(performance.now());
    tick();
    const interval = setInterval(tick, TICK_MS);
    return () => clearInterval(interval);
  }, [timer, receivedAt]);

  if (timer.paused) return timer.remainingMs;
  // `now` can be a moment older than a snapshot that has just arrived.
  const elapsedMs = Math.max(now - receivedAt, 0);
  return Math.max(timer.remainingMs - elapsedMs, 0);
}
