// Room constants for the pages a player opens from an invite link.
//
// `@shared/models/rooms` also defines the database tables, so importing a value
// from it pulls Zod and Drizzle into the page's first download. These copies keep
// the join link small; room-code.test.ts fails if they drift from the shared ones.
export const ROOM_CODE_PATTERN = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/;
export const MAX_PLAYERS = 4;

export function isRoomCode(value: string): boolean {
  return ROOM_CODE_PATTERN.test(value);
}
