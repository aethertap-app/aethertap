import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'

import { api, errorText, queryClient, refetchWhenIdle } from '@/lib/api'
import { artOf } from '@/lib/art-crop'
import { isToken, type MpcArt } from '@/lib/prints'

export type Board = 'commander' | 'main' | 'side' | 'maybe' | 'tokens'

/** Boards in the order a deck shows them, with their names. */
export const BOARDS: readonly { key: Board; label: string }[] = [
  { key: 'commander', label: 'Commander' },
  { key: 'main', label: 'Mainboard' },
  { key: 'side', label: 'Sideboard' },
  { key: 'maybe', label: 'Maybeboard' },
  { key: 'tokens', label: 'Tokens' },
]

export interface CardView {
  id: string
  oracle_id: string | null
  name: string
  mana_cost: string
  cmc: number
  type_line: string
  colors: string[]
  color_identity: string[]
  set: string
  set_name: string
  collector_number: string
  rarity: string
  lang: string
  layout: string
  oracle_text: string
  flavor_name: string | null
  image: string | null
  back_image: string | null
  legalities: Record<string, string> | null
  price_usd: string | null
  produced_mana: string[]
  game_changer: boolean
  artist: string
  frame: string
  frame_effects: string[]
  border_color: string
  full_art: boolean
  edhrec_rank: number | null
  released_at: string
  prices: Record<string, string | null> | null
  keywords: string[]
  power: string | null
  toughness: string | null
  loyalty: string | null
  reserved: boolean
}

export interface DeckCard {
  id: number
  board: Board
  quantity: number
  category: string | null
  position: number
  card: CardView
}

/** An MPC Autofill scan at a width in pixels; the address carries the picture's ending `.jpg`,
 * and the plain id decks and phones hold answers the same picture. */
export const mpcImage = (art: MpcArt, width = 400) => `/img/mpc/${art.id}.jpg?w=${width}`

/** The card a deck is known by: its first commander, else its first main card. */
export const leadCard = (cards: DeckCard[]) =>
  cards.find((c) => c.board === 'commander') ?? cards.find((c) => c.board === 'main')

/** The art a deck shows while its owner chose none: its lead card's Scryfall art, as the deck
 * shows that card. */
export function leadArt(cards: DeckCard[]): string | null {
  const lead = leadCard(cards)
  return artOf(lead?.card.image ?? null)
}

export interface Miss {
  id: number
  line: string
  reason: string
}

export interface Deck {
  id: number
  name: string
  /** The deck's author: the name held with it, or its owner's username. */
  author: string
  format: string | null
  updated_at: number
  cards: DeckCard[]
  misses: Miss[]
  /** The art the owner chose for the deck, with its placement; null while it is the commander's. */
  cover: string | null
  /** The owner's own labels; always empty on somebody else's deck. */
  tags: string[]
  /** Whether the signed-in user owns it; somebody else's deck is only to read. */
  mine: boolean
}

export interface DeckSummary {
  id: number
  name: string
  /** The deck's author: the name held with it, or its owner's username. */
  author: string
  format: string | null
  updated_at: number
  cards: number
  cover: string | null
  tags: string[]
}

/** A deck of another user. */
export interface OtherDeck extends DeckSummary {
  user_id: number
  username: string
}

/** The server's limits: characters in a tag, tags on a deck. */
export const TAG_MAX = 24
export const TAGS_MAX = 10

export const sameTag = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Every tag the decks wear, once each whatever its capitals, by name. */
export function deckTags(decks: { tags: string[] }[]): string[] {
  const seen = new Map<string, string>()
  for (const tag of decks.flatMap((d) => d.tags)) if (!seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag)
  return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
}

/** The formats the deck list can be filtered by. */
export const DECK_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'commander', label: 'Commander' },
  { value: 'standard', label: 'Standard' },
] as const
export type DeckFilter = (typeof DECK_FILTERS)[number]['value']
export type DeckOrder = 'newest' | 'oldest'

/** A deck's format by name, a dash where it has none. */
export const formatName = (format: string | null) =>
  DECK_FILTERS.find((f) => f.value === format)?.label ?? format ?? '\u2014'

/** The decks the list shows: the chosen format and every tag turned on, by their last change. Equal moments keep a
 * steady order, by id; the list itself is never changed. */
export function shownDecks(
  decks: DeckSummary[],
  filter: DeckFilter,
  order: DeckOrder,
  tags: string[] = [],
): DeckSummary[] {
  return decks
    .filter((d) => filter === 'all' || d.format === filter)
    .filter((d) => tags.every((tag) => d.tags.some((t) => sameTag(t, tag))))
    .sort((a, b) => {
      const byChange = order === 'newest' ? b.updated_at - a.updated_at : a.updated_at - b.updated_at
      return byChange || a.id - b.id
    })
}

export const DECKS = ['decks'] as const
export const OTHER_DECKS = ['decks', 'others'] as const
export const deckKey = (id: number) => ['deck', id] as const
export const neededTokensKey = (id: number) => ['deck', id, 'needed-tokens'] as const

export function useDecks() {
  return useQuery({ queryKey: DECKS, queryFn: () => api<DeckSummary[]>('/api/decks') })
}

/** Every other user's decks, by username, each user's newest change first. */
export function useOtherDecks() {
  return useQuery({ queryKey: OTHER_DECKS, queryFn: () => api<OtherDeck[]>('/api/decks/others') })
}

export function useDeck(id: number) {
  return useQuery({ queryKey: deckKey(id), queryFn: () => api<Deck>(`/api/decks/${id}`) })
}

/** Puts a deck the server answered in place, with what is read from its cards asked again. */
export function settled(deck: Deck) {
  queryClient.setQueryData(deckKey(deck.id), deck)
  void queryClient.invalidateQueries({ queryKey: neededTokensKey(deck.id) })
  void queryClient.invalidateQueries({ queryKey: DECKS })
}

/** The quiet refresh's answer: the deck takes the place of the one shown, unless a change of it is
 * running or waiting to be sent; then the deck is read from the server once the last ends. */
export function refreshSettled(deck: Deck) {
  if (queryClient.isMutating({ mutationKey: deckKey(deck.id) }) > 0) refetchWhenIdle(deckKey(deck.id))
  else settled(deck)
}

/** The quiet refresh, asked once per opening of a deck of one's own: the server brings the deck's
 * pictures and prices up to date and answers the deck, or 204 when there was nothing to do.
 * Silence is the rule: 204, an error and being offline are nothing to say, and the request is
 * never kept for later. */
export function refreshDeck(id: number) {
  return api<Deck>(`/api/decks/${id}/refresh`, { method: 'POST', wait: false })
    .then((deck) => {
      if (deck) refreshSettled(deck)
    })
    .catch(() => undefined)
}

/**
 * Every change to a deck applies on screen at once and is saved behind it; the server's answer
 * replaces what was guessed, and a refusal puts the deck back as it was.
 */
export function useDeckChange<T>(
  id: number,
  send: (input: T) => Promise<Deck>,
  guess?: (deck: Deck, input: T) => Deck,
) {
  return useMutation(deckChangeOptions(id, send, guess))
}

/** What a deck's changes run with, out of the hook so a test can drive them without React. Only the
 * last answer is kept, so an older one never replaces a newer guess; a refusal while newer changes
 * are on their way leaves theirs in place and reads the deck from the server once the last ends.
 * The changes carry the deck's name, so a save of another deck or print never counts against them. */
export function deckChangeOptions<T>(
  id: number,
  send: (input: T) => Promise<Deck>,
  guess?: (deck: Deck, input: T) => Deck,
) {
  return {
    mutationKey: deckKey(id),
    mutationFn: send,
    onMutate: async (input: T) => {
      await queryClient.cancelQueries({ queryKey: deckKey(id) })
      const before = queryClient.getQueryData<Deck>(deckKey(id))
      if (before && guess) queryClient.setQueryData(deckKey(id), guess(before, input))
      return { before }
    },
    onError: (error: unknown, _input: T, context: { before?: Deck } | undefined) => {
      // A refusal while newer changes are on their way must not write the old deck back over them.
      if (context?.before && queryClient.isMutating({ mutationKey: deckKey(id) }) <= 1)
        queryClient.setQueryData(deckKey(id), context.before)
      else if (context?.before) refetchWhenIdle(deckKey(id))
      toast.error(errorText(error))
    },
    onSuccess: (deck: Deck) => {
      // A newer change may be on its way; only the last answer is kept.
      if (queryClient.isMutating({ mutationKey: deckKey(id) }) <= 1) settled(deck)
      else void queryClient.invalidateQueries({ queryKey: DECKS })
    },
  }
}

/**
 * One change on many cards at once: each is sent on its own, so a refusal leaves the others
 * changed. Cards already on the board asked for are skipped. Names come back for the page to say
 * what happened; the deck is read again once, after the last request.
 */
export async function applyToCards(
  deck: Deck,
  chosen: DeckCard[],
  change: { board: Board } | { remove: true },
): Promise<{ done: string[]; failed: string[] }> {
  const done: string[] = []
  const failed: string[] = []
  for (const c of chosen) {
    if ('board' in change && c.board === change.board) continue
    const path = `/api/decks/${deck.id}/cards/${c.id}`
    try {
      if ('board' in change) await api(path, { method: 'PATCH', body: { board: change.board } })
      else await api(path, { method: 'DELETE' })
      done.push(c.card.name)
    } catch {
      failed.push(c.card.name)
    }
  }
  await queryClient.invalidateQueries({ queryKey: deckKey(deck.id) })
  return { done, failed }
}

/** One change on several decks, each sent on its own: a refusal leaves the others changed. Answers the names of the
 * decks that refused; the lists are read again once, after the last request. */
export async function applyToDecks<D extends { id: number; name: string }>(
  decks: D[],
  send: (deck: D) => Promise<unknown>,
): Promise<string[]> {
  const failed: string[] = []
  for (const deck of decks) {
    try {
      await send(deck)
    } catch {
      failed.push(deck.name)
    }
  }
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: DECKS }),
    ...decks.map((d) => queryClient.invalidateQueries({ queryKey: deckKey(d.id) })),
  ])
  return failed
}

/** Adds the tokens a deck's cards make. */
export const addTokens = (id: number) => api<Deck>(`/api/decks/${id}/tokens`, { method: 'POST' })

/** The formats a deck can start with. */
export const NEW_FORMATS = [
  { value: 'none', label: 'None' },
  { value: 'commander', label: 'Commander' },
  { value: 'standard', label: 'Standard' },
] as const
export type NewFormat = (typeof NEW_FORMATS)[number]['value']

/** The pasted text that adds one card under a board's heading: its name, which the server looks
 * the card up by; a token keeps its set and number, as its printing counts for tokens. */
export function addLine(card: CardView, heading: string): string {
  const printing = isToken(card) ? ` (${card.set}) ${card.collector_number}` : ''
  return `${heading}\n1 ${card.name}${printing}`
}

/** A pasted list as a new deck. A list the server refuses leaves no empty deck behind. */
export async function importList(name: string, format: NewFormat, text: string): Promise<Deck> {
  const made = await api<Deck>('/api/decks', {
    method: 'POST',
    body: { name, ...(format === 'none' ? {} : { format }) },
    // The list itself needs the server, so an empty deck must not be kept for later without it.
    wait: false,
  })
  try {
    const deck = await api<Deck>(`/api/decks/${made.id}/import`, { method: 'POST', body: { text } })
    settled(deck)
    return deck
  } catch (error) {
    // What the user must read is why the list failed, whether or not the clean up works.
    await api(`/api/decks/${made.id}`, { method: 'DELETE' }).catch(() => undefined)
    void queryClient.invalidateQueries({ queryKey: DECKS })
    throw error
  }
}

export function useCreateDeck() {
  return useMutation({
    mutationFn: (deck: { name: string; format?: string }) => api<Deck>('/api/decks', { method: 'POST', body: deck }),
    onSuccess: settled,
    onError: (error) => toast.error(errorText(error)),
  })
}
