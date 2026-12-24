import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'

import { api, errorText } from '@/lib/api'
import { settled, type Deck } from '@/lib/decks'

/** One preconstructed deck of MTGJSON's list. */
export interface Precon {
  /** The deck file's name, which making the deck asks for. */
  file: string
  name: string
  code: string
  /** The release date, year first. */
  released: string
  /** MTGJSON's type of deck, such as "Commander Deck". */
  kind: string
}

/** The kinds Create deck offers, in order; the last one, with no type, is every kind. */
export const KINDS = [
  { label: 'Commander decks', type: 'Commander Deck' },
  { label: 'Secret Lair', type: 'Secret Lair Drop' },
  { label: 'Jumpstart', type: 'Jumpstart' },
  { label: 'Theme decks', type: 'Theme Deck' },
  { label: 'Intro packs', type: 'Intro Pack' },
  { label: 'Starter decks', type: 'Starter Deck' },
  { label: 'Duel decks', type: 'Duel Deck' },
  { label: 'Planeswalker decks', type: 'Planeswalker Deck' },
  { label: 'Challenger decks', type: 'Challenger Deck' },
  { label: 'World Championship', type: 'World Championship Deck' },
  { label: 'Event decks', type: 'Event Deck' },
  { label: 'Every kind', type: null },
] as const
export type Kind = (typeof KINDS)[number]

export const countKind = (precons: Precon[], kind: Kind) =>
  kind.type === null ? precons.length : precons.filter((p) => p.kind === kind.type).length

const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()

/** What a deck is searched by, folded once: the list has thousands and is searched on every key. */
const folded = new WeakMap<Precon, string>()
function searched(p: Precon) {
  let text = folded.get(p)
  if (text === undefined) {
    text = fold(`${p.name} ${p.code} ${p.released.slice(0, 4)}`)
    folded.set(p, text)
  }
  return text
}

/** The kind's decks with every word typed in their name, set code or year, in the list's order. */
export function findPrecons(precons: Precon[], kind: Kind, text: string): Precon[] {
  const words = fold(text).split(/\s+/).filter(Boolean)
  return precons.filter(
    (p) => (kind.type === null || p.kind === kind.type) && words.every((w) => searched(p).includes(w)),
  )
}

export function usePrecons() {
  return useQuery({ queryKey: ['precons'], staleTime: Infinity, queryFn: () => api<Precon[]>('/api/precons') })
}

/** Makes one of them a deck of the user's. */
export function useCreatePrecon() {
  return useMutation({
    mutationFn: (file: string) => api<Deck>('/api/precons', { method: 'POST', body: { file } }),
    onSuccess: settled,
    onError: (error) => toast.error(errorText(error)),
  })
}
