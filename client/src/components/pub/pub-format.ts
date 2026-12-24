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
