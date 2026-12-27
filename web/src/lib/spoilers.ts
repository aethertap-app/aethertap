/** Home's Spoilers panel: cards spoiled for sets not out yet, the server remembering when each first
 * appeared and when this account last looked. */
import { useQuery } from '@tanstack/react-query'

import { api, queryClient } from '@/lib/api'
import type { CardView } from '@/lib/decks'
import { SPOILERS, toQuery } from '@/lib/search-query'

export interface Spoiler {
  card: CardView
  /** When Aethertap first saw the card spoiled: Unix seconds, as text. */
  first_seen: string
}

export interface Spoilers {
  cards: Spoiler[]
  /** When this account last opened Home, Unix seconds as text; null before the first time. */
  seen_at: string | null
}

export const SPOILERS_KEY = ['spoilers']

export function useSpoilers() {
  return useQuery({ queryKey: SPOILERS_KEY, queryFn: () => api<Spoilers>('/api/spoilers') })
}

/** Tells the server this account has now seen every spoiler shown, and writes the moment into the
 * kept answer: the panel remembers its own time for this visit, but a way back Home within the
 * kept minutes reads the kept one, and the same cards must not be New again. */
export async function markSpoilersSeen(): Promise<void> {
  await api<void>('/api/spoilers/seen', { method: 'POST' })
  const at = String(Math.floor(Date.now() / 1000))
  queryClient.setQueryData(SPOILERS_KEY, (old: Spoilers | undefined) => (old ? { ...old, seen_at: at } : old))
}

/** Search with the Spoilers chip on, newest spoiled first. */
export const SPOILERS_HREF = `/search?${new URLSearchParams({ q: toQuery(SPOILERS), order: 'spoiled', dir: 'desc' })}`

/** The spoilers that appeared after `seenAt`; all of them before the first look. */
export const isNew = (s: Spoiler, seenAt: string | null) => seenAt === null || Number(s.first_seen) > Number(seenAt)
