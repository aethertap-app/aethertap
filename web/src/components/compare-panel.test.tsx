import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { CompareResult } from '@/components/compare-panel'
import type { Comparison } from '@/lib/compare'
import type { Deck } from '@/lib/decks'
import { card, deckCard } from '@/lib/test-fixtures'

const deck: Deck = {
  id: 1,
  name: 'Test bed',
  author: 'admin',
  format: 'commander',
  updated_at: 1_764_000_000,
  cards: [
    deckCard({ name: 'Sol Ring', price_usd: '2.00' }, 1),
    deckCard({ name: 'Black Lotus', type_line: 'Artifact', price_usd: '600.00' }, 1),
    deckCard({ name: 'Lightning Bolt', type_line: 'Sorcery', cmc: 1 }, 4),
  ],
  misses: [],
  cover: null,
  tags: [],
  mine: true,
}
/** The pasted list: Sol Ring shared, Lightning Bolt with more copies, Fire only theirs. */
const comparison: Comparison = {
  cards: [
    { quantity: 1, board: 'main', card: card({ name: 'Sol Ring', price_usd: '2.00' }) },
    { quantity: 6, board: 'main', card: card({ name: 'Lightning Bolt', type_line: 'Sorcery', cmc: 1 }) },
    { quantity: 1, board: 'main', card: card({ name: 'Fire', type_line: 'Instant' }) },
  ],
  misses: [{ text: '1 Not A Real Card', reason: 'No card named Not A Real Card' }],
  unreadable: [{ text: '0 Broken line', reason: 'Quantity must be 1 to 999' }],
}
function render(given: Comparison = comparison, on: Deck = deck) {
  return renderToStaticMarkup(
    <TooltipProvider>
      <MemoryRouter>
        <CompareResult comparison={given} deck={on} />
      </MemoryRouter>
    </TooltipProvider>,
  )
}

describe('CompareResult', () => {
  it('summarises the four groups by names', () => {
    const html = render()
    expect(html).toContain('Shared')
    expect(html).toContain('Only yours')
    expect(html).toContain('Only theirs')
    expect(html).toContain('Count changed')
    // One name in each group but shared: Sol Ring; Black Lotus only yours; Fire only theirs;
    // Lightning Bolt changed. Every number says it counts names.
    expect(html).toContain('names')
  })

  it('groups the differences by card type with both totals', () => {
    const html = render()
    // Artifact: you have Sol Ring and Black Lotus, they have Sol Ring.
    expect(html).toContain('Artifact: you')
    expect(html).toContain('Sorcery: you')
    expect(html).toContain('Instant: you')
    // The columns are labelled, so colour is not the only clue.
    expect(html).toContain('Only yours')
    expect(html).toContain('Only theirs')
    expect(html).toContain('Black Lotus')
    expect(html).toContain('Fire')
  })

  it('shows both counts and the signed difference for a card whose count differs', () => {
    const html = render()
    expect(html).toContain('you 4')
    expect(html).toContain('they 6')
    expect(html).toContain('(+2)')
  })

  it('hides the shared cards until they are asked for', () => {
    expect(render()).not.toContain('Sol Ring')
  })

  it('lays the statistics out with a signed difference column', () => {
    const html = render()
    expect(html).toContain('You')
    expect(html).toContain('They')
    expect(html).toContain('Difference')
    expect(html).toContain('Average mana value')
    expect(html).toContain('Price')
    expect(html).toContain('Game Changers')
    // A Commander deck shows its bracket.
    expect(html).toContain('Bracket')
    // The colour rows sit under their own heading.
    expect(html).toContain('Colours')
    expect(html).toContain('Mana curve')
    // Sorcery: you 4, they 6: they hold two more.
    expect(html).toContain('+2')
  })

  it('lists the lines it could not read and the cards it could not match, with the reasons', () => {
    const html = render()
    expect(html).toContain('Lines not read')
    expect(html).toContain('0 Broken line')
    expect(html).toContain('Quantity must be 1 to 999')
    expect(html).toContain('Not matched')
    expect(html).toContain('1 Not A Real Card')
    expect(html).toContain('No card named Not A Real Card')
  })

  it('says so when the two lists are the same', () => {
    const same: Comparison = {
      cards: [{ quantity: 1, board: 'main', card: card({ name: 'Sol Ring' }) }],
      misses: [],
      unreadable: [],
    }
    const html = render(same, { ...deck, cards: [deckCard({ name: 'Sol Ring' })] })
    expect(html).toContain('The two lists are the same.')
  })
})
