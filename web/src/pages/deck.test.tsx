import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { ME, type Me } from '@/lib/api'
import { deckKey, neededTokensKey, type Deck } from '@/lib/decks'
import { deckRecordKey, type DeckRecord } from '@/lib/game-stats'
import type { NeededToken } from '@/lib/needed-tokens'
import { card, deckCard } from '@/lib/test-fixtures'
import { DeckPage } from '@/pages/deck'

const deck: Deck = {
  id: 1,
  name: 'Test bed',
  author: 'admin',
  format: 'commander',
  updated_at: 1_764_000_000,
  cards: [deckCard(card({ name: 'Sol Ring' }))],
  misses: [],
  cover: null,
  tags: [],
  mine: true,
}

/** A deck with a card on every board: a commander, a main deck creature, a side card, a token
 * and a maybe card. */
const grouped: Deck = {
  ...deck,
  cards: [
    deckCard(card({ name: 'Krark', type_line: 'Legendary Creature' }), 1, 'commander'),
    deckCard(card({ name: 'Thrun', type_line: 'Legendary Creature' }), 2, 'main'),
    deckCard(card({ name: 'Lightning Strike', type_line: 'Sorcery' }), 1, 'side'),
    deckCard(card({ name: 'Goblin', type_line: 'Token' }), 3, 'tokens'),
    deckCard(card({ name: 'Displace', type_line: 'Instant' }), 1, 'maybe'),
  ],
}

const me: Me = {
  signed_in: true,
  needs_code: false,
  must_change_password: false,
  must_set_totp: false,
  id: 1,
  username: 'dana',
  is_admin: false,
  must_choose_name: false,
  look: null,
}

/** The deck page as a browser shows it; `record` is the deck's kept record once it has arrived,
 * and `at` picks another deck or address to open it at. */
function renderDeck(record?: DeckRecord, at?: { deck?: Deck; path?: string; tokens?: NeededToken[] }) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, status: 200, json: async () => [] })),
  )
  const client = new QueryClient()
  client.setQueryData(ME, me)
  client.setQueryData(deckKey(1), at?.deck ?? deck)
  if (record) client.setQueryData(deckRecordKey(1), record)
  if (at?.tokens) client.setQueryData(neededTokensKey(1), at.tokens)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[at?.path ?? '/decks/1']}>
          <Routes>
            <Route path="/decks/:id" element={<DeckPage />} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

describe("another user's deck", () => {
  afterEach(() => vi.unstubAllGlobals())
  it('shows its statistics and the tokens it needs, without its record', () => {
    const tokens = [{ card: card({ name: 'Orc Army', power: '0', toughness: '0' }), from: ['Sauron'] }]
    const html = renderDeck({ games: 4, wins: 2 } as DeckRecord, { deck: { ...deck, mine: false }, tokens })
    expect(html).toContain('>Statistics<')
    expect(html).toContain('Mana curve')
    expect(html).not.toContain('4 played')
    expect(html).toContain('Needed tokens')
    expect(html).toContain('0 / 0')
    expect(html).not.toContain('>Controls<')
  })
})

describe('the deck page', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('holds every whole-deck button in the Controls panel', () => {
    const html = renderDeck()
    expect(html).toContain('>Controls<')
    for (const word of ['Share', 'Combos', 'Compare', 'Rename', 'Add tokens', 'Delete deck']) {
      expect(html).toContain(word)
    }
    // The header keeps the Group and View switches; the deck's buttons are out of it, and there is
    // no Options menu.
    expect(html).not.toContain('Options')
    // On a phone every one of those buttons is at least a 44 px touch target.
    expect(html).toContain('min-h-11')
  })
  it('offers the format as a drop-down in the Format panel', () => {
    const html = renderDeck()
    // The drop-down shows the deck's format and is at least a 44 px touch target on a phone.
    expect(html).toContain('aria-label="Format"')
    expect(html).toContain('>Commander<')
    expect(html).toContain('max-md:min-h-11')
    // The three-button switch is gone: an unselected option is no longer in the markup.
    expect(html).not.toContain('>Standard<')
  })
})
describe('a line the import did not match', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('has a named Dismiss whose tap reaches it on a phone', () => {
    const html = renderDeck(undefined, {
      deck: { ...deck, misses: [{ id: 2, line: '1 Not A Real Card', reason: 'No card named Not A Real Card' }] },
    })
    expect(html).toContain('Not matched')
    expect(html).toContain('1 Not A Real Card')
    expect(html).toContain('aria-label="Dismiss 1 Not A Real Card"')
  })
})
describe('the deck record line', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('says the record once the deck has been played', () => {
    expect(renderDeck({ games: 12, wins: 5 })).toContain('Games: 12 played, 5 won')
  })
  it('says nothing while the deck has not been played', () => {
    expect(renderDeck()).not.toContain('played,')
    expect(renderDeck({ games: 0, wins: 0 })).not.toContain('played,')
  })
})
describe('the deck page grouping', () => {
  afterEach(() => vi.unstubAllGlobals())
  /** Where a section's title sits in the markup, or -1 when the section is not there. */
  const at = (html: string, title: string) => html.indexOf(`<h3>${title}</h3>`)
  it('opens on Boards, sections in order, the commander once', () => {
    const html = renderDeck(undefined, { deck: grouped })
    // Boards is the default grouping: its Mainboard section shows, a type section does not, and
    // the switch reads Boards then Types.
    const places = ['Commander', 'Mainboard', 'Sideboard', 'Maybeboard', 'Tokens'].map((t) => at(html, t))
    for (const place of places) expect(place).toBeGreaterThan(-1)
    expect(places).toEqual([...places].sort((a, b) => a - b))
    expect(at(html, 'Creature')).toBe(-1)
    expect(html.indexOf('>Boards<')).toBeLessThan(html.indexOf('>Types<'))
    // The commander's card sits in the Commander section only: the table draws a card once per
    // view, so the Boards view counts it for the same listing the Types view should show.
    const krarks = (h: string) => h.split('Krark').length - 1
    const types = renderDeck(undefined, { deck: grouped, path: '/decks/1?group=types' })
    expect(krarks(html)).toBe(krarks(types))
  })
  it('opens Types from the address, in its own sections', () => {
    const html = renderDeck(undefined, { deck: grouped, path: '/decks/1?group=types' })
    expect(at(html, 'Mainboard')).toBe(-1)
    expect(at(html, 'Creature')).toBeGreaterThan(-1)
    const places = ['Commander', 'Creature', 'Sideboard', 'Tokens', 'Maybeboard'].map((t) => at(html, t))
    for (const place of places) expect(place).toBeGreaterThan(-1)
    expect(places).toEqual([...places].sort((a, b) => a - b))
  })
})
