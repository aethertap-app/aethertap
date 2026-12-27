import { describe, expect, it } from 'vitest'

import { findCard, splitCardText } from '@/lib/card-links'
import type { CardView } from '@/lib/decks'
import { card } from '@/lib/test-fixtures'

/** A `Record<lowercase name, CardView>`, the same shape `byName` makes. */
function byName(cards: CardView[]): Record<string, CardView> {
  return Object.fromEntries(cards.map((c) => [c.name.toLowerCase(), c]))
}

const solRing = card({ name: 'Sol Ring' })
const moxJet = card({ name: 'Mox Jet' })
const fireIce = card({ name: 'Fire // Ice' })
const cards = byName([solRing, moxJet, fireIce])

describe('splitCardText', () => {
  it('returns plain text untouched when nothing matches', () => {
    expect(splitCardText('tap a land', cards)).toEqual([{ kind: 'text', text: 'tap a land' }])
    expect(splitCardText('', cards)).toEqual([])
  })

  it('splits a known card name out of running text', () => {
    expect(splitCardText('Tap Sol Ring.', cards)).toEqual([
      { kind: 'text', text: 'Tap ' },
      { kind: 'card', text: 'Sol Ring', card: solRing },
      { kind: 'text', text: '.' },
    ])
  })

  it('matches case-insensitively, keeping the text exactly as written', () => {
    expect(splitCardText('tap SOL ring now', cards)).toEqual([
      { kind: 'text', text: 'tap ' },
      { kind: 'card', text: 'SOL ring', card: solRing },
      { kind: 'text', text: ' now' },
    ])
  })

  it('matches whole names only, not inside a longer word', () => {
    expect(splitCardText('Sol Ringing', cards)).toEqual([{ kind: 'text', text: 'Sol Ringing' }])
    expect(splitCardText('aSol Ring', cards)).toEqual([{ kind: 'text', text: 'aSol Ring' }])
    expect(splitCardText('Sol Ring, Sol Ring', cards)).toEqual([
      { kind: 'card', text: 'Sol Ring', card: solRing },
      { kind: 'text', text: ', ' },
      { kind: 'card', text: 'Sol Ring', card: solRing },
    ])
  })

  it('prefers the longest name first', () => {
    const short = card({ name: 'Sol' })
    const long = card({ name: 'Sol Ring' })
    const pieces = splitCardText('Sol Ring', byName([short, long]))
    expect(pieces).toEqual([{ kind: 'card', text: 'Sol Ring', card: long }])
  })

  it('matches a double faced card by each face name', () => {
    expect(splitCardText('Cast Fire.', cards)).toEqual([
      { kind: 'text', text: 'Cast ' },
      { kind: 'card', text: 'Fire', card: fireIce },
      { kind: 'text', text: '.' },
    ])
    expect(splitCardText('Ice.', cards)).toEqual([
      { kind: 'card', text: 'Ice', card: fireIce },
      { kind: 'text', text: '.' },
    ])
    expect(splitCardText('Fire // Ice', cards)).toEqual([{ kind: 'card', text: 'Fire // Ice', card: fireIce }])
  })

  it('builds the names once per set of cards and keeps the sets apart', () => {
    const onlySol = byName([solRing])
    const onlyMox = byName([moxJet])
    // The same set of cards answers the same way twice over, from the list it built once.
    const once = [{ kind: 'card', text: 'Sol Ring', card: solRing }]
    expect(splitCardText('Sol Ring', onlySol)).toEqual(once)
    expect(splitCardText('Sol Ring', onlySol)).toEqual(once)
    // Another set keeps its own names.
    expect(splitCardText('Sol Ring', onlyMox)).toEqual([{ kind: 'text', text: 'Sol Ring' }])
  })
})

describe('findCard', () => {
  it('finds by full name, lowercase key, or face name', () => {
    expect(findCard(cards, 'Sol Ring')).toBe(solRing)
    expect(findCard(cards, 'sol ring')).toBe(solRing)
    expect(findCard(cards, 'Fire')).toBe(fireIce)
    expect(findCard(cards, 'Ice')).toBe(fireIce)
    expect(findCard(cards, 'nope')).toBeUndefined()
  })
})
