import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'

import { ScryfallChoices } from '@/components/art-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { CardView } from '@/lib/decks'
import { card } from '@/lib/test-fixtures'

/** One page of a card's printings, as the server answers it. */
interface Page {
  cards: CardView[]
  total: number
  has_more: boolean
}

/** The picker as a browser sees it, with the printings already in its cache. */
function render(pages: Page[]) {
  const c = card({ name: 'Forest', type_line: 'Basic Land' })
  const client = new QueryClient()
  client.setQueryData(['search', `oracleid:${c.oracle_id} include:extras lang:en`, true, 'pages'], {
    pages,
    pageParams: pages.map((_, i) => i + 1),
  })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter>
          <ScryfallChoices card={c} slot={{ card: c.id, face: 0, art: null }} onPick={() => {}} />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

describe('ScryfallChoices', () => {
  it('counts the loaded printings against all of them', () => {
    const html = render([{ cards: [card({ name: 'Forest' })], total: 500, has_more: true }])
    expect(html).toContain('1 of 500')
  })

  it('offers More while the answer has more pages', () => {
    const html = render([{ cards: [card({ name: 'Forest' })], total: 500, has_more: true }])
    expect(html).toContain('More')
  })

  it('offers no More when the last page has come', () => {
    const html = render([{ cards: [card({ name: 'Forest' })], total: 1, has_more: false }])
    expect(html).not.toContain('More')
  })
})
