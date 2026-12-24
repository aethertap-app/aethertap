import { describe, expect, it } from 'vitest'
import { compareDecks, counted, frontKey, pastedAsDeckCards } from '@/lib/compare'
import type { CompareCard } from '@/lib/compare'
import type { Board, CardView } from '@/lib/decks'
import { card, deckCard } from '@/lib/test-fixtures'

/** A pasted card, as the server answers it. */
const pasted = (entries: [string, number, Partial<CardView>?][]): CompareCard[] =>
  entries.map(([name, quantity, change]) => ({
    quantity,
    board: 'main' as Board,
    card: card({ name, ...change }),
  }))

describe('frontKey', () => {
  it('takes the front face of a two-faced card, in lower case', () => {
    expect(frontKey('Fire // Ice')).toBe('fire')
    expect(frontKey('SOL RING')).toBe('sol ring')
  })
})

describe('counted', () => {
  it('counts only the commander and main boards, and no tokens', () => {
    expect(counted({ board: 'side', card: card() })).toBe(false)
    expect(counted({ board: 'maybe', card: card() })).toBe(false)
    expect(counted({ board: 'tokens', card: card() })).toBe(false)
    expect(counted({ board: 'main', card: card({ layout: 'token' }) })).toBe(false)
    expect(counted({ board: 'main', card: card({ type_line: 'Token Creature' }) })).toBe(false)
    expect(counted({ board: 'commander', card: card() })).toBe(true)
    expect(counted({ board: 'main', card: card() })).toBe(true)
  })
})

describe('compareDecks', () => {
  it('matches by name, ignoring case and printing, and sums the copies', () => {
    const yours = [deckCard({ name: 'Sol Ring' }, 1), deckCard({ name: 'Sol Ring' }, 3)]
    const diff = compareDecks(yours, pasted([['SOL RING', 4]]))
    expect(diff.identical).toBe(true)
    expect(diff.shared).toBe(1)
  })

  it('matches a two-faced card by its front name', () => {
    const diff = compareDecks([deckCard({ name: 'Fire // Ice' })], pasted([['fire', 1]]))
    expect(diff.identical).toBe(true)
  })

  it('sorts each name into its group', () => {
    const yours = [
      deckCard({ name: 'Sol Ring' }, 1),
      deckCard({ name: 'Black Lotus' }, 1),
      deckCard({ name: 'Lightning Bolt', type_line: 'Sorcery' }, 4),
    ]
    const theirs = pasted([
      ['Sol Ring', 1],
      ['Fire', 1, { type_line: 'Instant' }],
      ['Lightning Bolt', 6, { type_line: 'Sorcery' }],
    ])
    const diff = compareDecks(yours, theirs)
    expect(diff.identical).toBe(false)
    expect(diff.shared).toBe(1)
    expect(diff.onlyYou).toBe(1)
    expect(diff.onlyThey).toBe(1)
    expect(diff.changed).toBe(1)
  })

  it('counts names, not copies', () => {
    const yours = [deckCard({ name: 'Sol Ring' }, 4)]
    const diff = compareDecks(
      yours,
      pasted([
        ['Sol Ring', 1],
        ['sol ring', 1],
      ]),
    )
    // One name on each side, four copies against two: the counts differ.
    expect(diff.changed).toBe(1)
    expect(diff.shared).toBe(0)
  })

  it('groups by card type in the app order, and leaves out types with no difference', () => {
    const yours = [
      deckCard({ name: 'Sol Ring', type_line: 'Artifact' }, 1),
      deckCard({ name: 'Black Lotus', type_line: 'Artifact' }, 1),
      deckCard({ name: 'Lightning Bolt', type_line: 'Sorcery' }, 1),
    ]
    const theirs = pasted([
      ['Sol Ring', 1, { type_line: 'Artifact' }],
      ['Fire', 1, { type_line: 'Instant' }],
    ])
    const diff = compareDecks(yours, theirs)
    // Instant, then Sorcery, then Artifact; a type only shared in stays out.
    expect(diff.groups.map((g) => g.type)).toEqual(['Instant', 'Sorcery', 'Artifact'])
    const artifact = diff.groups.find((g) => g.type === 'Artifact')
    expect(artifact?.onlyYou.map((e) => e.name)).toEqual(['Black Lotus'])
    expect(artifact?.shared.map((e) => e.name)).toEqual(['Sol Ring'])
  })

  it('sorts each list by mana value then name', () => {
    const yours = [
      deckCard({ name: 'A Boon', type_line: 'Artifact', cmc: 2 }, 1),
      deckCard({ name: 'Z Boon', type_line: 'Artifact', cmc: 1 }, 1),
      deckCard({ name: 'C Boon', type_line: 'Artifact', cmc: 1 }, 1),
    ]
    const diff = compareDecks(yours, [])
    expect(diff.groups[0]?.onlyYou.map((e) => e.name)).toEqual(['C Boon', 'Z Boon', 'A Boon'])
  })

  it('leaves tokens out on both sides', () => {
    const yours = [deckCard({ name: 'Goblin', type_line: 'Token Creature' }, 4)]
    const diff = compareDecks(yours, pasted([['Goblin', 1]]))
    expect(diff.onlyThey).toBe(1)
    expect(diff.identical).toBe(false)
    const pastedToken = compareDecks([], pasted([['Goblin', 1, { layout: 'double_faced_token' }]]))
    expect(pastedToken.shared).toBe(0)
    expect(pastedToken.identical).toBe(true)
  })

  it('counts only the commander and main boards of the deck', () => {
    const yours = [
      deckCard({ name: 'Side Card' }, 1, 'side'),
      deckCard({ name: 'Maybe Card' }, 1, 'maybe'),
      deckCard({ name: 'Main Card' }, 1, 'main'),
    ]
    expect(compareDecks(yours, []).onlyYou).toBe(1)
  })
})

describe('pastedAsDeckCards', () => {
  it('reads pasted cards as deck cards, so deckStats reads them alike', () => {
    const cards = pastedAsDeckCards(pasted([['Sol Ring', 2]]))
    expect(cards[0]).toMatchObject({ board: 'main', quantity: 2 })
    expect(cards[0]?.card.name).toBe('Sol Ring')
  })
})
