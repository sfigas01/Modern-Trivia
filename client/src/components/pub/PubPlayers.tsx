import { useState } from 'react';
import type { PubPlayer } from '@shared/models/pub';

import type { UsePubRoomResult } from '@/hooks/use-pub-room';
import { PixelAvatar, PixelButton } from '@/components/pixel/Pixel';

/** Who has joined. Pass `removePlayer` to let the host remove people. */
export function PubPlayers({
  players,
  viewerId,
  removePlayer,
}: {
  players: PubPlayer[];
  viewerId?: string;
  removePlayer?: UsePubRoomResult['removePlayer'];
}) {
  // Removing takes two taps, because it can't be undone.
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  return (
    <ul className="tc-stack tc-roster" data-testid="pub-players">
      {players.map((player, index) => {
        const isConfirming = confirmingId === player.id;
        return (
          <li
            key={player.id}
            className="tc-sub tc-player"
            data-faded={player.presence !== 'online' || undefined}
          >
            <PixelAvatar name={player.nickname} index={index} />
            <span className="tc-player__name">
              {player.nickname}
              {player.id === viewerId && <span className="tc-player__note"> (you)</span>}
            </span>
            {player.isHost && <span className="tc-badge">Host</span>}
            {removePlayer && !player.isHost && (
              <PixelButton
                variant={isConfirming ? 'red' : 'stone'}
                size="sm"
                disabled={removePlayer.isPending}
                aria-label={
                  isConfirming ? `Confirm removing ${player.nickname}` : `Remove ${player.nickname}`
                }
                onClick={() => {
                  if (!isConfirming) return setConfirmingId(player.id);
                  setConfirmingId(null);
                  removePlayer.mutate({ playerId: player.id });
                }}
              >
                {isConfirming ? 'Sure?' : 'Remove'}
              </PixelButton>
            )}
          </li>
        );
      })}
    </ul>
  );
}
