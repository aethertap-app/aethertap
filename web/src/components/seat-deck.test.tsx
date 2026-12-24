import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { SeatDeck } from '@/components/seat-deck'
import type { GameDeck } from '@/lib/game'

const deck = (id: number, user: number, username: string, name: string): GameDeck => ({
  user_id: user,
  username,
  deck_id: id,
  name,
  format: 'commander',
  commander: 'Krenko',
  commanders: ['Krenko'],
  art: null,
})
const decks = [deck(1, 1, 'ada', 'Goblins'), deck(2, 2, 'bren', 'Elves')]
const render = (user: number | null, picked: number | null) =>
  renderToStaticMarkup(
    <SeatDeck decks={decks} user={user} deck={picked} onPick={() => {}}>
      <p>Commander search</p>
    </SeatDeck>,
  )

describe('SeatDeck', () => {
  it("opens on the player's own decks, never mixed with anyone else's", () => {
    const html = render(1, 1)
    expect(html).toContain('Goblins')
    expect(html).not.toContain('Elves')
    expect(html).toContain('bren&#x27;s decks')
  })

  it('opens on the lender of a borrowed deck', () => {
    const html = render(1, 2)
    expect(html).toContain('Elves')
    expect(html).not.toContain('Goblins')
  })

  it('opens a guest on the commander search, with no decks of their own', () => {
    const html = render(null, null)
    expect(html).toContain('Commander search')
    expect(html).not.toContain('My decks')
  })
})
