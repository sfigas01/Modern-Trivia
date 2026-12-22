import { describe, expect, it } from 'vitest';
import * as shared from '@shared/models/rooms';

import { isRoomCode, MAX_PLAYERS, ROOM_CODE_PATTERN } from './room-code';

describe('room-code', () => {
  it('stays in step with the shared room model', () => {
    expect(ROOM_CODE_PATTERN.source).toBe(shared.ROOM_CODE_PATTERN.source);
    expect(ROOM_CODE_PATTERN.flags).toBe(shared.ROOM_CODE_PATTERN.flags);
    expect(MAX_PLAYERS).toBe(shared.MAX_PLAYERS);
  });

  it.each(['ABCD2', 'abcd2', 'ABCD', 'ABCD23', 'ABCD0', 'ABCDI', ''])(
    'agrees with roomCodeSchema on %j',
    (value) => {
      expect(isRoomCode(value)).toBe(shared.roomCodeSchema.safeParse(value).success);
    }
  );
});
