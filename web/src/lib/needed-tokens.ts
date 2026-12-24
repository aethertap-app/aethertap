import { useQuery } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { neededTokensKey, type CardView } from '@/lib/decks'

/** A token or emblem the deck's cards make, with the names of those cards. */
export interface NeededToken {
  card: CardView
  from: string[]
}

export function useNeededTokens(deckId: number) {
  return useQuery({
    queryKey: neededTokensKey(deckId),
    queryFn: () => api<NeededToken[]>(`/api/decks/${deckId}/needed-tokens`),
  })
}

/** "From" and the cards that make a token: up to three by name, the rest counted. */
export function fromText(names: string[]) {
  const shown = names.length > 3 ? names.slice(0, 2) : names
  const last = names.length > 3 ? `${names.length - 2} more` : shown.at(-1)
  const first = names.length > 3 ? shown : shown.slice(0, -1)
  return `From ${first.length ? `${first.join(', ')} and ` : ''}${last ?? ''}`
}

/** A token's power and toughness as printed, or nothing for one that is no creature. */
export const powerText = (card: CardView) =>
  card.power !== null && card.toughness !== null ? `${card.power} / ${card.toughness}` : ''
