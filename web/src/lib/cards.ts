import type { CardView } from '@/lib/decks'

/** Cards keyed by lower case name. */
export const byName = (cards: CardView[]) => Object.fromEntries(cards.map((c) => [c.name.toLowerCase(), c]))

/** The text cards are imported as: bare for the deck's main board, under a header for the maybeboard. */
export function importText(cards: { name: string; quantity?: number }[], maybe: boolean) {
  const text = cards.map((c) => `${c.quantity ?? 1} ${c.name}`).join('\n')
  return maybe ? `Maybeboard\n${text}` : text
}
