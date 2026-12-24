import { useState } from 'react';
import { useLocation } from 'wouter';

import type { UsePubRoomResult } from '@/hooks/use-pub-room';
import { PixelButton } from '@/components/pixel/Pixel';
import { PixelDialog } from '@/components/pixel/Game';

/**
 * The way out of a game, on every screen before the final results. Leaving keeps
 * the session, so the home page can offer the way back in with the score kept.
 */
export function PubExit({ isHost, end }: { isHost: boolean; end: UsePubRoomResult['end'] }) {
  const [isOpen, setIsOpen] = useState(false);
  const [, setLocation] = useLocation();

  return (
    <>
      <PixelButton variant="stone" size="sm" onClick={() => setIsOpen(true)}>
        Exit
      </PixelButton>
      <PixelDialog
        open={isOpen}
        onOpenChange={setIsOpen}
        title="Leave the game?"
        description={
          isHost
            ? 'If you leave without ending it, the game waits for you after the next answer. “Rejoin game” on the home page brings you back.'
            : 'Your score is kept. “Rejoin game” on the home page brings you back while the game is on.'
        }
      >
        {isHost && (
          <PixelButton variant="red" block disabled={end.isPending} onClick={() => end.mutate({})}>
            End for everyone
          </PixelButton>
        )}
        <PixelButton variant={isHost ? 'stone' : 'red'} block onClick={() => setLocation('/')}>
          {isHost ? 'Leave it running' : 'Leave game'}
        </PixelButton>
        <PixelButton variant="magenta" block onClick={() => setIsOpen(false)}>
          Keep playing
        </PixelButton>
      </PixelDialog>
    </>
  );
}
