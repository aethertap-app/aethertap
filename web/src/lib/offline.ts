/** What a change does while it waits on the device for the server: which changes may wait, what
 * they do to the answers already kept, and what the interface gets back. The kept answers are read
 * through `read`, never changed in place; a change about a deck or print that is not kept cannot
 * wait, so the interface keeps its own optimistic answer for it. */

import type { CardView, Deck, DeckCard, DeckSummary } from '@/lib/decks'
import { BOARDS } from '@/lib/decks'
import type { Print } from '@/lib/prints'

export interface Held {
  kind: 'deck' | 'print' | 'game'
  /** What it belongs to, such as the deck's name. */
  about: string
  /** What changed, such as "Nazgul, 9 copies". */
  detail: string
  /** New text for kept answers by path; null forgets one. */
  edits: Record<string, unknown>
  /** What the request would have answered. */
  answer: unknown
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

const DECK = /^\/api\/decks\/(-?\d+)$/
const DECK_CARD = /^\/api\/decks\/(-?\d+)\/cards\/(-?\d+)$/
const DECK_MISS = /^\/api\/decks\/(-?\d+)\/misses\/(-?\d+)$/
const PRINT = /^\/api\/prints\/(-?\d+)$/
const QUEUE = /^\/api\/print-queue\/(-?\d+)$/

const DECKS = '/api/decks'
const PRINTS = '/api/prints'
const QUEUE_PATH = '/api/print-queue'

/** A moment in ms goes to the Unix seconds the deck's `updated_at` keeps, as the server writes it. */
const secondsOf = (at: number) => Math.floor(at / 1000)

/** `n` of a thing, pluralised as the waiting list names them. */
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The count a deck's list entry shows: every copy but the maybeboard's and the tokens'. */
const played = (cards: DeckCard[]) =>
  cards.filter((c) => c.board !== 'maybe' && c.board !== 'tokens').reduce((n, c) => n + c.quantity, 0)

/** The address the printings picker reads: every printing of a card's oracle, itself included,
 * whichever dialog opened it. */
const printingsPath = (oracleId: string, lang: string) =>
  `/api/cards/search?${new URLSearchParams({ q: `oracleid:${oracleId} include:extras lang:${lang}`, prints: 'true' }).toString()}`

function isDeck(v: unknown): v is Deck {
  return (
    isObject(v) &&
    typeof v['id'] === 'number' &&
    typeof v['name'] === 'string' &&
    typeof v['author'] === 'string' &&
    (v['format'] === null || typeof v['format'] === 'string') &&
    typeof v['updated_at'] === 'number' &&
    Array.isArray(v['cards']) &&
    Array.isArray(v['misses']) &&
    (v['cover'] === null || typeof v['cover'] === 'string') &&
    Array.isArray(v['tags']) &&
    typeof v['mine'] === 'boolean'
  )
}

function isSummary(v: unknown): v is DeckSummary {
  return (
    isObject(v) &&
    typeof v['id'] === 'number' &&
    typeof v['name'] === 'string' &&
    typeof v['author'] === 'string' &&
    (v['format'] === null || typeof v['format'] === 'string') &&
    typeof v['updated_at'] === 'number' &&
    typeof v['cards'] === 'number' &&
    (v['cover'] === null || typeof v['cover'] === 'string') &&
    Array.isArray(v['tags'])
  )
}

/** The kept list of decks, or null when it is not kept as one. */
function deckList(v: unknown): DeckSummary[] | null {
  if (!Array.isArray(v)) return null
  const decks: DeckSummary[] = []
  for (const d of v) {
    if (!isSummary(d)) return null
    decks.push(d)
  }
  return decks
}

function isPrint(v: unknown): v is Print {
  return (
    isObject(v) &&
    typeof v['id'] === 'number' &&
    typeof v['name'] === 'string' &&
    Array.isArray(v['slots']) &&
    isObject(v['cards'])
  )
}

/** A kept answer entry the print list and the queue go by, with its words enough. */
type Named = { id: number; name: string }

function isNamed(v: unknown): v is Named {
  return isObject(v) && typeof v['id'] === 'number' && typeof v['name'] === 'string'
}

/** The kept list each entry keeps its whole shape; only the words it goes by are checked. */
function namedList(v: unknown): Named[] | null {
  if (!Array.isArray(v)) return null
  const list: Named[] = []
  for (const e of v) {
    if (!isNamed(e)) return null
    list.push(e)
  }
  return list
}

/** A printing as the picker's answer holds it: enough of the card to wear and to name. */
function isPrinting(v: unknown): v is CardView {
  return (
    isObject(v) &&
    typeof v['id'] === 'string' &&
    typeof v['set'] === 'string' &&
    typeof v['collector_number'] === 'string'
  )
}

/** The picked printing from the kept answer of the printings the picker read. */
function printingCards(v: unknown): CardView[] | null {
  if (!isObject(v) || !Array.isArray(v['cards'])) return null
  const cards: CardView[] = []
  for (const c of v['cards']) {
    if (!isPrinting(c)) return null
    cards.push(c)
  }
  return cards
}

/** The list entry takes what the deck now knows of it: its name, format, count, tags, art and the
 * moment it last changed. The author is the entry's own. */
function follow(list: DeckSummary[], deck: Deck, at: number): DeckSummary[] {
  return list.map((d) =>
    d.id === deck.id
      ? {
          ...d,
          name: deck.name,
          format: deck.format,
          cards: played(deck.cards),
          tags: [...deck.tags],
          cover: deck.cover,
          updated_at: secondsOf(at),
        }
      : d,
  )
}

/** The deck with one card changed and the moment the deck changed. */
function withCard(deck: Deck, cardId: number, change: Partial<DeckCard>, at: number): Deck {
  return {
    ...deck,
    updated_at: secondsOf(at),
    cards: deck.cards.map((c) => (c.id === cardId ? { ...c, ...change } : c)),
  }
}

export async function hold(
  change: { method: string; path: string; body?: unknown },
  read: (path: string) => Promise<unknown>,
  at: number,
): Promise<Held | null> {
  // A query string after a path is not part of its id, nor of the kept address it edits.
  const path = change.path.split('?')[0] as string
  const body = isObject(change.body) ? change.body : null

  // The answer a kept deck change gives: the changed deck in place, and the list's entry after it
  // when the list is kept.
  const deckHeld = async (deckPath: string, about: string, deck: Deck, detail: string): Promise<Held> => {
    const edits: Record<string, unknown> = { [deckPath]: deck }
    const list = deckList(await read(DECKS))
    if (list) edits[DECKS] = follow(list, deck, at)
    return { kind: 'deck', about, detail, edits, answer: deck }
  }

  // A new deck, made on the device at once with minus the moment it was asked for as its id.
  if (change.method === 'POST' && path === DECKS) {
    const name = body && typeof body['name'] === 'string' ? body['name'] : null
    if (name === null) return null
    const format = body && typeof body['format'] === 'string' && body['format'] !== '' ? body['format'] : null
    const [me, keptList] = await Promise.all([read('/api/auth/me'), read(DECKS)])
    const author = isObject(me) && typeof me['username'] === 'string' ? me['username'] : ''
    const deck: Deck = {
      id: -at,
      name,
      author,
      format,
      updated_at: secondsOf(at),
      cards: [],
      misses: [],
      cover: null,
      tags: [],
      mine: true,
    }
    const edits: Record<string, unknown> = { [`/api/decks/${-at}`]: deck }
    const list = deckList(keptList)
    if (list) {
      edits[DECKS] = [
        {
          id: deck.id,
          name: deck.name,
          author: deck.author,
          format: deck.format,
          updated_at: deck.updated_at,
          cards: played(deck.cards),
          cover: deck.cover,
          tags: [...deck.tags],
        },
        ...list,
      ]
    }
    return { kind: 'deck', about: name, detail: 'New deck', edits, answer: deck }
  }

  const deckMatch = DECK.exec(path)
  const cardMatch = DECK_CARD.exec(path)
  const missMatch = DECK_MISS.exec(path)

  // The deck's own fields: a changed one says what it became, several say all of them, in order.
  if (deckMatch && change.method === 'PATCH') {
    const deckPath = `/api/decks/${deckMatch[1]}`
    const before = await read(deckPath)
    if (!isDeck(before)) return null
    if (!body) return null
    const detail: string[] = []
    let deck: Deck = { ...before }
    if (typeof body['name'] === 'string') {
      deck = { ...deck, name: body['name'] }
      detail.push(`Renamed to ${body['name']}`)
    }
    if (typeof body['format'] === 'string') {
      deck = { ...deck, format: body['format'] === '' ? null : body['format'] }
      detail.push('Format changed')
    }
    if (typeof body['cover'] === 'string') {
      deck = { ...deck, cover: body['cover'] === '' ? null : body['cover'] }
      detail.push('Art changed')
    }
    if (Array.isArray(body['tags']) && body['tags'].every((t: unknown) => typeof t === 'string')) {
      deck = { ...deck, tags: [...(body['tags'] as string[])] }
      detail.push('Tags changed')
    }
    if (detail.length === 0) return null
    deck = { ...deck, updated_at: secondsOf(at) }
    return deckHeld(deckPath, before.name, deck, detail.join(', '))
  }

  // A deck gone: its own answer is forgotten and its entry leaves the list.
  if (deckMatch && change.method === 'DELETE') {
    const deckPath = `/api/decks/${deckMatch[1]}`
    const before = await read(deckPath)
    if (!isDeck(before)) return null
    const edits: Record<string, unknown> = { [deckPath]: null }
    const list = deckList(await read(DECKS))
    if (list) edits[DECKS] = list.filter((d) => d.id !== before.id)
    return { kind: 'deck', about: before.name, detail: 'Deleted', edits, answer: { removed: true } }
  }

  // One card of the deck: its copies, its board or its printing, each needing the card the deck
  // holds today.
  if (cardMatch && change.method === 'PATCH') {
    const deckPath = `/api/decks/${cardMatch[1]}`
    const before = await read(deckPath)
    if (!isDeck(before)) return null
    if (!body) return null
    const row = before.cards.find((c) => c.id === Number(cardMatch[2]))
    if (!row) return null
    if (typeof body['printing'] === 'string') {
      const oracleId = row.card.oracle_id
      if (oracleId === null) return null
      // The picker reads English first, and the language the user turned to after.
      let printing: CardView | undefined
      for (const lang of new Set(['en', row.card.lang, 'any'])) {
        printing ??= printingCards(await read(printingsPath(oracleId, lang)))?.find((p) => p.id === body['printing'])
      }
      if (!printing) return null
      const deck = withCard(before, row.id, { card: printing }, at)
      const set = printing.set.toUpperCase()
      return deckHeld(deckPath, before.name, deck, `${row.card.name}, ${set} ${printing.collector_number}`)
    }
    const board = BOARDS.find((b) => b.key === body['board'])
    if (board) {
      const deck = withCard(before, row.id, { board: board.key }, at)
      return deckHeld(deckPath, before.name, deck, `${row.card.name} to ${board.label}`)
    }
    if (typeof body['quantity'] === 'number') {
      const deck = withCard(before, row.id, { quantity: body['quantity'] }, at)
      return deckHeld(deckPath, before.name, deck, `${row.card.name}, ${plural(body['quantity'], 'copy', 'copies')}`)
    }
    return null
  }

  // A card out of the deck.
  if (cardMatch && change.method === 'DELETE') {
    const deckPath = `/api/decks/${cardMatch[1]}`
    const before = await read(deckPath)
    if (!isDeck(before)) return null
    const row = before.cards.find((c) => c.id === Number(cardMatch[2]))
    if (!row) return null
    const deck: Deck = {
      ...before,
      updated_at: secondsOf(at),
      cards: before.cards.filter((c) => c.id !== row.id),
    }
    return deckHeld(deckPath, before.name, deck, `${row.card.name} deleted`)
  }

  // A line of the import let go. The deck says what remains; no card's name is needed.
  if (missMatch && change.method === 'DELETE') {
    const deckPath = `/api/decks/${missMatch[1]}`
    const before = await read(deckPath)
    if (!isDeck(before)) return null
    const missId = Number(missMatch[2])
    const deck: Deck = {
      ...before,
      updated_at: secondsOf(at),
      misses: before.misses.filter((m) => m.id !== missId),
    }
    return deckHeld(deckPath, before.name, deck, 'Line dismissed')
  }

  const printMatch = PRINT.exec(path)

  // The print's own fields: a changed one says what it became, in order, name first.
  if (printMatch && change.method === 'PATCH') {
    const printPath = `/api/prints/${printMatch[1]}`
    const before = await read(printPath)
    if (!isPrint(before)) return null
    if (!body) return null
    const detail: string[] = []
    let print: Print = { ...before }
    if (typeof body['name'] === 'string') {
      print = { ...print, name: body['name'] }
      detail.push(`Renamed to ${body['name']}`)
    }
    if (body['sheet'] !== undefined && isObject(body['sheet'])) {
      // The body is text the interface sent; the sheet's shape is the interface's to get right.
      print = { ...print, sheet: body['sheet'] as unknown as Print['sheet'] }
      detail.push('Layout changed')
    }
    if (Array.isArray(body['slots'])) {
      print = { ...print, slots: body['slots'] }
      detail.push('Cards changed')
    }
    if (typeof body['preset_id'] === 'number') {
      print = { ...print, preset_id: body['preset_id'] }
      detail.push('Preset changed')
    }
    if (detail.length === 0) return null
    const edits: Record<string, unknown> = { [printPath]: print }
    if (typeof body['name'] === 'string') {
      const list = namedList(await read(PRINTS))
      if (list) edits[PRINTS] = list.map((p) => (p.id === print.id ? { ...p, name: print.name } : p))
    }
    return { kind: 'print', about: before.name, detail: detail.join(', '), edits, answer: print }
  }

  // A print out of the queue: the queue after it, and the name from the queue when it is kept.
  const queueMatch = QUEUE.exec(path)
  if (queueMatch && change.method === 'DELETE') {
    const printId = Number(queueMatch[1])
    const kept = namedList(await read(QUEUE_PATH))
    const edits: Record<string, unknown> = {}
    if (kept) edits[QUEUE_PATH] = kept.filter((p) => p.id !== printId)
    return {
      kind: 'print',
      about: kept?.find((p) => p.id === printId)?.name ?? 'Print queue',
      detail: 'Out of the queue',
      edits,
      answer: { removed: true },
    }
  }

  // A finished game: nothing is kept for it and the server answers nothing.
  if (change.method === 'POST' && path === '/api/games') {
    const seats = body && Array.isArray(body['seats']) ? body['seats'].length : 0
    return {
      kind: 'game',
      about: 'Finished game',
      detail: plural(seats, 'player', 'players'),
      edits: {},
      answer: null,
    }
  }

  // Imports, tokens, exports, sharing and the session never wait.
  return null
}
