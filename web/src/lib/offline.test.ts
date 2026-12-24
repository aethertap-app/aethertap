import { describe, expect, it } from 'vitest'

import { hold } from '@/lib/offline'
import { card, deckCard, sheet } from '@/lib/test-fixtures'
import type { Deck, DeckSummary } from '@/lib/decks'
import type { Print } from '@/lib/prints'
import type { QueuePrint } from '@/lib/print-queue'

const AT = 1765990000123
const SECONDS = Math.floor(AT / 1000)

function deck(change: Partial<Deck> = {}): Deck {
  return {
    id: 7,
    name: 'Seven',
    author: 'admin',
    format: 'commander',
    updated_at: 0,
    cards: [],
    misses: [],
    cover: null,
    tags: [],
    mine: true,
    ...change,
  }
}

function summary(id: number, change: Partial<DeckSummary> = {}): DeckSummary {
  return {
    id,
    name: `Deck ${id}`,
    author: 'admin',
    format: 'commander',
    updated_at: 11,
    cards: 4,
    cover: null,
    tags: [],
    ...change,
  }
}

function testPrint(change: Partial<Print> = {}): Print {
  return {
    id: 3,
    name: 'Sheet three',
    deck_id: null,
    updated_at: 0,
    preset_id: null,
    sheet: sheet(),
    slots: [],
    cards: {},
    printed: {},
    exported: {},
    ...change,
  }
}

/** The kept answers, and the paths `read` was asked for. */
function kept(answers: Record<string, unknown>) {
  const reads: string[] = []
  const read = async (path: string) => {
    reads.push(path)
    return path in answers ? answers[path] : null
  }
  return { read, reads }
}

const printingsAddress = (oracleId: string) =>
  `/api/cards/search?${new URLSearchParams({ q: `oracleid:${oracleId} include:extras lang:en`, prints: 'true' })}`

describe('hold', () => {
  it('makes a new deck on the device, first in the list, with the kept owner as its author', async () => {
    const answers = { '/api/auth/me': { username: 'wise' }, '/api/decks': [summary(7)] }
    const { read } = kept(answers)

    const first = await hold({ method: 'POST', path: '/api/decks', body: { name: 'Eight' } }, read, AT)
    const second = await hold(
      { method: 'POST', path: '/api/decks', body: { name: 'Nine', format: 'standard' } },
      read,
      AT,
    )

    expect(first?.kind).toBe('deck')
    expect(first?.about).toBe('Eight')
    expect(first?.detail).toBe('New deck')
    expect(first?.answer).toEqual({
      id: -AT,
      name: 'Eight',
      author: 'wise',
      format: null,
      updated_at: SECONDS,
      cards: [],
      misses: [],
      cover: null,
      tags: [],
      mine: true,
    })
    expect(first?.edits[`/api/decks/${-AT}`]).toEqual(first?.answer)
    expect(first?.edits['/api/decks']).toEqual([
      { id: -AT, name: 'Eight', author: 'wise', format: null, updated_at: SECONDS, cards: 0, cover: null, tags: [] },
      summary(7),
    ])
    expect(second?.answer).toMatchObject({ name: 'Nine', format: 'standard' })
  })

  it('follows the deck in the kept list, counting every copy but the maybeboard and tokens', async () => {
    const naz = deckCard({ name: 'Nazgul', oracle_id: 'or-naz' }, 4)
    const other = deckCard({ name: 'Sol Ring' }, 2)
    const maybe = deckCard({ name: 'Delay' }, 3, 'maybe')
    const tokens = deckCard({ name: 'Goblin' }, 5, 'tokens')
    const answers = {
      '/api/decks/7': deck({ cards: [naz, other, maybe, tokens], tags: ['old'] }),
      '/api/decks': [summary(7, { cards: 7 }), summary(8, { cards: 99 })],
    }
    const { read } = kept(answers)

    const out = await hold({ method: 'PATCH', path: `/api/decks/7/cards/${naz.id}`, body: { quantity: 9 } }, read, AT)

    expect(out).not.toBeNull()
    const entries = out?.edits['/api/decks'] as DeckSummary[]
    expect(entries).toHaveLength(2)
    expect(entries?.[0]).toEqual({
      ...summary(7),
      name: 'Seven',
      cards: 11,
      updated_at: SECONDS,
      tags: ['old'],
    })
    expect(entries?.[1]).toEqual(summary(8, { cards: 99 }))
  })

  it('changes each field the deck wears and says what changed, several joined in order', async () => {
    const answers = { '/api/decks/7': deck(), '/api/decks': [summary(7)] }
    const { read } = kept(answers)

    const renamed = await hold({ method: 'PATCH', path: '/api/decks/7', body: { name: 'Eight' } }, read, AT)
    expect(renamed?.about).toBe('Seven')
    expect(renamed?.detail).toBe('Renamed to Eight')
    expect(renamed?.answer).toMatchObject({ name: 'Eight' })

    const unformatted = await hold({ method: 'PATCH', path: '/api/decks/7', body: { format: '' } }, read, AT)
    expect(unformatted?.detail).toBe('Format changed')
    expect(unformatted?.answer).toMatchObject({ format: null })

    const covered = await hold(
      { method: 'PATCH', path: '/api/decks/7', body: { cover: '/img/decks/7/cover.png' } },
      read,
      AT,
    )
    expect(covered?.detail).toBe('Art changed')
    expect(covered?.answer).toMatchObject({ cover: '/img/decks/7/cover.png' })

    const tagged = await hold({ method: 'PATCH', path: '/api/decks/7', body: { tags: ['fast', 'budget'] } }, read, AT)
    expect(tagged?.detail).toBe('Tags changed')
    expect(tagged?.answer).toMatchObject({ tags: ['fast', 'budget'] })

    const several = await hold(
      { method: 'PATCH', path: '/api/decks/7', body: { name: 'Nine', format: 'standard', cover: '', tags: ['t'] } },
      read,
      AT,
    )
    expect(several?.detail).toBe('Renamed to Nine, Format changed, Art changed, Tags changed')
    expect(several?.answer).toMatchObject({ name: 'Nine', format: 'standard', cover: null, tags: ['t'] })
  })

  it('deletes the deck: its answer is forgotten, its list entry goes', async () => {
    const answers = { '/api/decks/7': deck(), '/api/decks': [summary(7), summary(8)] }
    const { read } = kept(answers)

    const out = await hold({ method: 'DELETE', path: '/api/decks/7' }, read, AT)

    expect(out?.about).toBe('Seven')
    expect(out?.detail).toBe('Deleted')
    expect(out?.answer).toEqual({ removed: true })
    expect(out?.edits['/api/decks/7']).toBeNull()
    expect(out?.edits['/api/decks']).toEqual([summary(8)])
  })

  it("changes a card's copies, naming the card and counting one copy alone", async () => {
    const naz = deckCard({ name: 'Nazgul' }, 4)
    const answers = { '/api/decks/7': deck({ cards: [naz] }) }
    const { read } = kept(answers)

    const nine = await hold({ method: 'PATCH', path: `/api/decks/7/cards/${naz.id}`, body: { quantity: 9 } }, read, AT)
    expect(nine?.detail).toBe('Nazgul, 9 copies')
    expect(nine?.answer).toMatchObject({ cards: [{ id: naz.id, quantity: 9 }] })

    const one = await hold({ method: 'PATCH', path: `/api/decks/7/cards/${naz.id}`, body: { quantity: 1 } }, read, AT)
    expect(one?.detail).toBe('Nazgul, 1 copy')
  })

  it('moves a card to a board, naming the board as the deck shows it', async () => {
    const naz = deckCard({ name: 'Nazgul' }, 4)
    const answers = { '/api/decks/7': deck({ cards: [naz] }) }
    const { read } = kept(answers)

    const out = await hold({ method: 'PATCH', path: `/api/decks/7/cards/${naz.id}`, body: { board: 'side' } }, read, AT)

    expect(out?.detail).toBe('Nazgul to Sideboard')
    expect(out?.answer).toMatchObject({ cards: [{ id: naz.id, board: 'side' }] })
  })

  it('replaces a card with the printing the kept printings hold, naming its set and number', async () => {
    const oracle = 'or-naz'
    const naz = deckCard({ name: 'Nazgul', oracle_id: oracle }, 4)
    const picked = card({ id: '0096-ltr', name: 'Nazg\u00fbl', oracle_id: oracle, set: 'ltr', collector_number: '100' })
    const answers = {
      '/api/decks/7': deck({ cards: [naz] }),
      [printingsAddress(oracle)]: { cards: [picked], total: 1 },
    }
    const { read } = kept(answers)

    const out = await hold(
      { method: 'PATCH', path: `/api/decks/7/cards/${naz.id}`, body: { printing: picked.id } },
      read,
      AT,
    )

    expect(out?.detail).toBe('Nazgul, LTR 100')
    expect(out?.answer).toMatchObject({ cards: [{ id: naz.id, card: picked }] })
  })

  it('cannot take the printing change when the kept printings do not hold it', async () => {
    const naz = deckCard({ name: 'Nazgul', oracle_id: 'or-naz' }, 4)
    const { read } = kept({ '/api/decks/7': deck({ cards: [naz] }) })

    const out = await hold(
      { method: 'PATCH', path: `/api/decks/7/cards/${naz.id}`, body: { printing: 'nope' } },
      read,
      AT,
    )

    expect(out).toBeNull()
  })

  it('deletes a card from the deck, saying the card is deleted', async () => {
    const naz = deckCard({ name: 'Nazgul' }, 4)
    const answers = { '/api/decks/7': deck({ cards: [naz, deckCard({ name: 'Sol Ring' })] }) }
    const { read } = kept(answers)

    const out = await hold({ method: 'DELETE', path: `/api/decks/7/cards/${naz.id}` }, read, AT)

    expect(out?.detail).toBe('Nazgul deleted')
    const answer = out?.answer as Deck | undefined
    expect(answer?.cards).toHaveLength(1)
    expect(answer?.cards?.[0]?.card.name).toBe('Sol Ring')
  })

  it('dismisses a missed line, saying the line is dismissed', async () => {
    const answers = {
      '/api/decks/7': deck({ misses: [{ id: 2, line: 'Goblin', reason: 'not a card' }] }),
    }
    const { read } = kept(answers)

    const out = await hold({ method: 'DELETE', path: '/api/decks/7/misses/2' }, read, AT)

    expect(out?.detail).toBe('Line dismissed')
    const answer = out?.answer as Deck | undefined
    expect(answer?.misses).toEqual([])
  })

  it('changes each field the print wears and follows its name into the kept list', async () => {
    const answers = {
      '/api/prints/3': testPrint(),
      '/api/prints': [
        { id: 3, name: 'Sheet three', deck_id: null, updated_at: 0, cards: 8, sheets: 1, cover: null, no_art: 0 },
      ],
    }
    const { read } = kept(answers)

    const renamed = await hold({ method: 'PATCH', path: '/api/prints/3', body: { name: 'Nine' } }, read, AT)
    expect(renamed?.kind).toBe('print')
    expect(renamed?.about).toBe('Sheet three')
    expect(renamed?.detail).toBe('Renamed to Nine')
    expect(renamed?.answer).toMatchObject({ name: 'Nine' })
    expect(renamed?.edits['/api/prints']).toEqual([
      { id: 3, name: 'Nine', deck_id: null, updated_at: 0, cards: 8, sheets: 1, cover: null, no_art: 0 },
    ])

    const layout = await hold(
      { method: 'PATCH', path: '/api/prints/3', body: { sheet: sheet({ dpi: 600 }) } },
      read,
      AT,
    )
    expect(layout?.detail).toBe('Layout changed')
    expect(layout?.answer).toMatchObject({ sheet: sheet({ dpi: 600 }) })

    const slots = await hold({ method: 'PATCH', path: '/api/prints/3', body: { slots: [null, null] } }, read, AT)
    expect(slots?.detail).toBe('Cards changed')
    expect(slots?.answer).toMatchObject({ slots: [null, null] })

    const preset = await hold({ method: 'PATCH', path: '/api/prints/3', body: { preset_id: 4 } }, read, AT)
    expect(preset?.detail).toBe('Preset changed')
    expect(preset?.answer).toMatchObject({ preset_id: 4 })

    const several = await hold(
      { method: 'PATCH', path: '/api/prints/3', body: { name: 'Nine', preset_id: 4 } },
      read,
      AT,
    )
    expect(several?.detail).toBe('Renamed to Nine, Preset changed')
  })

  it('takes a print out of the queue, naming it from the kept queue', async () => {
    const queue: QueuePrint[] = [
      { id: 4, name: 'Sheet A', deck_id: null, queued_at: AT },
      { id: 5, name: 'Sheet B', deck_id: 7, queued_at: AT + 1 },
    ]
    const { read } = kept({ '/api/print-queue': queue })

    const out = await hold({ method: 'DELETE', path: '/api/print-queue/4' }, read, AT)

    expect(out?.kind).toBe('print')
    expect(out?.about).toBe('Sheet A')
    expect(out?.detail).toBe('Out of the queue')
    expect(out?.answer).toEqual({ removed: true })
    expect(out?.edits['/api/print-queue']).toEqual([queue[1]])
  })

  it('falls back to the plain name when the queue is not kept or holds no such print', async () => {
    const missing = await hold(
      { method: 'DELETE', path: '/api/print-queue/9' },
      kept({ '/api/print-queue': [] }).read,
      AT,
    )
    expect(missing?.about).toBe('Print queue')

    const unkept = await hold({ method: 'DELETE', path: '/api/print-queue/9' }, kept({}).read, AT)
    expect(unkept?.about).toBe('Print queue')
    expect(unkept?.edits).toEqual({})
  })

  it('takes a finished game, saying how many players, with nothing kept for it', async () => {
    const { read, reads } = kept({})

    const out = await hold(
      {
        method: 'POST',
        path: '/api/games',
        body: {
          device_id: 'g1',
          format: 'commander',
          seats: [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }],
        },
      },
      read,
      AT,
    )

    expect(out).toEqual({ kind: 'game', about: 'Finished game', detail: '4 players', edits: {}, answer: null })
    expect(reads).toEqual([])
  })

  it('takes a change on a deck made on the device, whose id is minus the moment', async () => {
    const naz = deckCard({ name: 'Nazgul' }, 1)
    const answers = {
      [`/api/decks/${-AT}`]: deck({ id: -AT, name: 'New', cards: [naz] }),
      '/api/decks': [summary(-AT, { name: 'New' })],
    }
    const { read } = kept(answers)

    const out = await hold(
      { method: 'PATCH', path: `/api/decks/${-AT}/cards/${naz.id}`, body: { quantity: 2 } },
      read,
      AT,
    )

    expect(out?.kind).toBe('deck')
    expect(out?.about).toBe('New')
    expect(out?.detail).toBe('Nazgul, 2 copies')
    expect(out?.edits[`/api/decks/${-AT}`]).toMatchObject({ id: -AT })
    expect(out?.edits['/api/decks']).toEqual([summary(-AT, { name: 'New', cards: 2, updated_at: SECONDS })])
  })

  it('changes nothing it was given', async () => {
    const naz = deckCard({ name: 'Nazgul' }, 4)
    const heldDeck = deck({ cards: [naz] })
    const heldList = [summary(7)]
    const change = { method: 'PATCH', path: `/api/decks/7/cards/${naz.id}`, body: { quantity: 9 } }
    const answers = { '/api/decks/7': heldDeck, '/api/decks': heldList }
    const bodiesBefore = structuredClone(change.body)
    const deckBefore = structuredClone(heldDeck)
    const listBefore = structuredClone(heldList)

    const out = await hold(change, kept(answers).read, AT)

    expect(out).not.toBeNull()
    expect(change).toEqual({ method: 'PATCH', path: `/api/decks/7/cards/${naz.id}`, body: bodiesBefore })
    expect(heldDeck).toEqual(deckBefore)
    expect(heldList).toEqual(listBefore)
    const answer = out?.answer as Deck | undefined
    expect(answer?.cards?.[0]?.quantity).toBe(9)
  })

  it('answers null when the deck is not kept, reading nothing else', async () => {
    const { read, reads } = kept({})

    const out = await hold({ method: 'PATCH', path: '/api/decks/9', body: { name: 'X' } }, read, AT)

    expect(out).toBeNull()
    expect(reads).toEqual(['/api/decks/9'])
  })

  it('never waits an import, a token run or the session', async () => {
    const { read } = kept({ '/api/decks/7': deck() })

    const imported = await hold({ method: 'POST', path: '/api/decks/7/import', body: { text: 'x' } }, read, AT)
    const tokens = await hold({ method: 'POST', path: '/api/decks/7/tokens' }, read, AT)
    const signIn = await hold({ method: 'POST', path: '/api/auth/sign-in', body: { username: 'a' } }, read, AT)

    expect(imported).toBeNull()
    expect(tokens).toBeNull()
    expect(signIn).toBeNull()
  })
})
