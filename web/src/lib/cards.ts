import type { CardView } from '@/lib/decks'

/** Cards keyed by lower case name. */
export const byName = (cards: CardView[]) => Object.fromEntries(cards.map((c) => [c.name.toLowerCase(), c]))
