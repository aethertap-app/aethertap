import { useQuery } from '@tanstack/react-query'

import { api } from '@/lib/api'
import type { CardView } from '@/lib/decks'

/** One combo from Commander Spellbook, in plain words. */
export interface Combo {
  id: string
  /** The card names the combo uses. */
  cards: string[]
  /** The one card short of the combo, on a combo one card away only. */
  missing: string | null
  /** What the combo produces. */
  produces: string[]
  /** The steps, line breaks kept. */
  steps: string
  /** Easy and notable prerequisites, one a line. */
  prerequisites: string
  /** Mana needed, Commander Spellbook's own notation. */
  mana: string
}

/** Combos in the deck and combos one card short. */
export interface CombosResult {
  included: Combo[]
  almost: Combo[]
  /** Every distinct card name used by any combo, as a card view. */
  cards: CardView[]
  /** True when the answer holds more combos than the two lists show. */
  more: boolean
}

export const combosKey = (id: number) => ['combos', id] as const

/** A deck's combos; fetched only while `enabled`, never on a timer. */
export function useCombos(id: number, enabled: boolean) {
  return useQuery({
    queryKey: combosKey(id),
    queryFn: () => api<CombosResult>(`/api/decks/${id}/combos`),
    enabled,
  })
}

// A line number already in the text, so an ordered list does not number it twice.
const LEADING_NUMBER = /^\s*\d+(?:[.)]\s*|\s+)/

/** The steps as a numbered list's lines: split on line breaks, empty lines dropped, a number
 * already at the start of a line removed so it is not double-numbered. */
export function stepLines(steps: string): string[] {
  return steps
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim().replace(LEADING_NUMBER, '').trim())
    .filter((line) => line.length > 0)
}
