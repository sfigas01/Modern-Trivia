import type { PubPlayer, PubStanding } from '@shared/models/pub';

const ORDINAL_SUFFIX: Partial<Record<Intl.LDMLPluralRule, string>> = {
  one: 'st',
  two: 'nd',
  few: 'rd',
};
const ordinalRules = new Intl.PluralRules('en', { type: 'ordinal' });

export function ordinal(value: number): string {
  return `${value}${ORDINAL_SUFFIX[ordinalRules.select(value)] ?? 'th'}`;
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export function categoriesLabel(categories: string[]): string {
  return categories.includes('All') ? 'All categories' : categories.join(', ');
}

export function nicknamesOf(playerIds: string[], players: PubPlayer[]): string {
  const nicknames = new Map(players.map((player) => [player.id, player.nickname]));
  return playerIds.map((id) => nicknames.get(id) ?? 'Left the game').join(', ');
}

/** First place, which players can share. Nobody wins a game without points. */
export function winnerLabel(standings: PubStanding[]): string {
  const winners = standings.filter(({ rank, score }) => rank === 1 && score > 0);
  const names = winners.map(({ nickname }) => nickname).join(' & ');
  if (winners.length === 0) return 'The game ended without a winner';
  return winners.length === 1 ? `Winner: ${names}` : `It’s a tie: ${names}`;
}
