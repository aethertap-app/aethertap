import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'

import { DeckBar } from '@/components/deck-bar'
import type { DeckSummary } from '@/lib/decks'

const deck = (id: number): DeckSummary => ({
  id,
  name: `Deck ${id}`,
  author: 'dana',
  format: null,
  updated_at: 0,
  cards: 60,
  cover: null,
  tags: [],
})

const render = (chosen: DeckSummary[]) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <DeckBar chosen={chosen} all={false} onAll={() => {}} onDelete={() => {}} onClear={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  )

describe('the selection bar', () => {
  it('gives one deck its own controls', () => {
    const html = render([deck(1)])
    for (const name of ['Make a print', 'Tags', 'Share', 'aria-label="More"', 'Delete']) expect(html).toContain(name)
  })

  it('offers several decks only what works on all of them', () => {
    const html = render([deck(1), deck(2)])
    for (const name of ['Tags', 'Add tokens', 'Delete']) expect(html).toContain(name)
    for (const name of ['Make a print', 'Share', 'aria-label="More"', 'Visibility']) expect(html).not.toContain(name)
  })
})
