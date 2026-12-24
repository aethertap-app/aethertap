import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeckPicture, ShareDeck, ShareWindow } from '@/components/deck-image'
import type { Deck } from '@/lib/decks'
import { shareKey } from '@/lib/share'
import { card, deckCard } from '@/lib/test-fixtures'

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
/** The share window with the share query already answered, or with nothing cached yet. */
function renderWindow(info: { code: string } | null) {
  const client = new QueryClient()
  if (info) client.setQueryData(shareKey(1), info)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ShareWindow deck={deck} />
    </QueryClientProvider>,
  )
}
describe('the deck picture', () => {
  it("says the deck's real format, and shows the bracket only when it is not Standard", () => {
    const commander = renderToStaticMarkup(<DeckPicture deck={deck} />)
    expect(commander).toContain('>commander</span>')
    expect(commander).toContain('Bracket')
    const standard = renderToStaticMarkup(<DeckPicture deck={{ ...deck, format: 'standard' }} />)
    expect(standard).toContain('>standard</span>')
    expect(standard).not.toContain('Bracket')
    const none = renderToStaticMarkup(<DeckPicture deck={{ ...deck, format: null }} />)
    expect(none).not.toContain('>commander</span>')
    expect(none).not.toContain('>standard</span>')
  })
})
describe('the share window', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('waits for the code before it draws or offers the picture', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })),
    )
    const html = renderWindow(null)
    // Nothing drawn yet: no picture, no code field, and the two buttons wait.
    expect(html).not.toContain('Built with <span')
    expect(html).not.toContain('Copy code')
    expect(html).toContain('Download PNG')
    expect((html.match(/disabled=""/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })
  it('shows the code with its Copy button and the picture', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })),
    )
    const html = renderWindow({ code: 'AETH1:abc' })
    expect(html).toContain('AETH1:abc')
    expect(html).toContain('Copy code')
    expect(html).toContain('Built with <span')
    // The picture is there, so the two buttons work.
    expect(html).not.toContain('disabled=""')
  })
})
describe('the Share button', () => {
  it('is one button on the deck page', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })),
    )
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <ShareDeck deck={deck} />
      </QueryClientProvider>,
    )
    expect(html).toContain('Share')
    expect(html).toContain('min-h-11')
  })
})
