import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { DECKS, OTHER_DECKS, type DeckSummary, type OtherDeck } from '@/lib/decks'
import { PRINTS, type PrintSummary } from '@/lib/prints'
import { PRINT_QUEUE, type QueuePrint } from '@/lib/print-queue'
import { DecksPage } from '@/pages/decks'

const bed: DeckSummary = {
  id: 1,
  name: 'Test bed',
  author: 'admin',
  format: 'commander',
  updated_at: 1_764_000_000,
  cards: 60,
  cover: null,
  tags: [],
}

const urza: PrintSummary = {
  id: 7,
  name: 'Urza sheet',
  deck_id: 1,
  updated_at: 1_764_000_000,
  cards: 60,
  sheets: 2,
  cover: null,
  no_art: 0,
}

/** The Decks page with the lists already answered. */
function renderDecks(
  decks: DeckSummary[],
  prints: PrintSummary[] = [],
  queue: QueuePrint[] = [],
  others: OtherDeck[] = [],
) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, status: 200, json: async () => [] })),
  )
  const client = new QueryClient()
  client.setQueryData(DECKS, decks)
  client.setQueryData(OTHER_DECKS, others)
  client.setQueryData(PRINTS, prints)
  client.setQueryData(PRINT_QUEUE, queue)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>
          <DecksPage />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const count = (html: string, re: RegExp) => (html.match(re) ?? []).length

describe('the Decks page', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('offers Create deck once, in the header, the touch target growing on a phone', () => {
    const html = renderDecks([bed])
    expect(count(html, /Create deck</g)).toBe(1)
    // The header control pattern: the touch target grows to 44 px on a phone.
    expect(html).toContain('min-h-11')
  })

  it('shows the empty line, with the print queue saying so beside it', () => {
    const html = renderDecks([])
    expect(html).toContain('No decks yet')
    expect(html).toContain('Nothing in the queue. Add a print from its page.')
    // Create deck is in the header and nowhere else on the page.
    expect(count(html, /Create deck</g)).toBe(1)
  })

  it('ticks every deck with a box of its own, one per view, without a select mode', () => {
    const html = renderDecks([bed, { ...bed, id: 2, name: 'Second bed' }])
    // The static markup renders the table and the phone list, so each deck ticks in both.
    expect(count(html, /role="checkbox"/g)).toBe(4)
    expect(count(html, /aria-label="Select Test bed"/g)).toBe(2)
    expect(count(html, /aria-label="Select Second bed"/g)).toBe(2)
    // No selection bar without a tick.
    expect(html).not.toContain('Selected decks')
  })

  it('shows the author in the Author column after Name and in the small line under the deck', () => {
    const html = renderDecks([bed])
    const author = html.indexOf('>Author</th>')
    expect(author).toBeGreaterThan(-1)
    expect(author).toBeLessThan(html.indexOf('>Format</th>'))
    expect(html).toContain('>admin</td>')
    // The phone list says the author in its small text line too.
    expect(html).toContain('admin · Commander ·')
  })

  it('keeps Format its own column and says the Changed order on its heading', () => {
    const html = renderDecks([bed])
    // The Changed heading carries the order for screen readers, newest change first to start.
    expect(html).toContain('aria-sort="descending"')
    expect(html).toContain('Changed')
    // On a phone the order button says the order in words.
    expect(html).toContain('Newest change first')
  })

  it('offers the format filter: All, Commander and Standard', () => {
    const html = renderDecks([bed])
    expect(html).toContain('aria-label="Format"')
    expect(html).toContain('All</button>')
    expect(html).toContain('Commander</button>')
    expect(html).toContain('Standard</button>')
  })

  it('keeps the print rows under their deck, with their sheets', () => {
    const html = renderDecks([bed], [urza])
    // The deck's row comes first, its print's row under it, in both views.
    expect(html.indexOf('/decks/1')).toBeGreaterThan(-1)
    expect(html.indexOf('/prints/7')).toBeGreaterThan(html.indexOf('/decks/1'))
    expect(html).toContain('Urza sheet')
    // The sheets say their number: twice in the table (narrow and wide) and once in the list.
    expect(count(html, /2 sheets</g)).toBe(3)
  })

  it('says In queue only on a queued print', () => {
    const other: PrintSummary = { ...urza, id: 8, name: 'Brain Storm sheet', sheets: 3 }
    const queued: QueuePrint = { id: 7, name: 'Urza sheet', deck_id: 1, queued_at: 1_764_000_000_000 }
    const html = renderDecks([bed], [urza, other], [queued])
    // Two prints, one queued: the badge stands once per view, on the queued print alone.
    expect(count(html, /In queue</g)).toBe(2)
    // With an empty queue no print says so.
    expect(count(renderDecks([bed], [urza, other]), /In queue</g)).toBe(0)
  })

  it('shows an unknown format as it is, and none as a long dash, without breaking the row', () => {
    const html = renderDecks([
      { ...bed, format: 'legacy' },
      { ...bed, id: 2, name: 'Plain bed', format: null },
    ])
    // An unknown format shows as it was sent; a deck with none shows a long dash, never nothing.
    expect(html).toContain('>legacy<')
    expect(html).toContain('\u2014')
    // The rows stand: the names and the card counts are there.
    expect(html).toContain('Test bed')
    expect(html).toContain('Plain bed')
    expect(html).toContain('>60</td>')
  })

  it('filters by tag only once a deck wears one', () => {
    expect(renderDecks([bed])).not.toContain('Filter by tag')
    const html = renderDecks([{ ...bed, tags: ['Casual'] }])
    expect(html).toContain('Filter by tag')
  })

  it("lists nobody's decks until a player is picked", () => {
    const theirs: OtherDeck = { ...bed, id: 9, name: 'Goblins', user_id: 2, username: 'marta' }
    const html = renderDecks([bed], [], [], [theirs])
    expect(html).toContain('Pick a player to see their decks.')
    expect(html).not.toContain('Goblins')
    expect(renderDecks([bed])).toContain('No other player has a deck yet.')
  })
})
