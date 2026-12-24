import type { CardView } from '@/lib/decks'

/** The card in `cards` whose name matches `name`, case-insensitively; undefined if none. */
export function findCardByName(cards: readonly CardView[], name: string): CardView | undefined {
  const key = name.toLowerCase()
  return cards.find((c) => c.name.toLowerCase() === key)
}
