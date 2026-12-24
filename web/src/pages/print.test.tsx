import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { RouterProvider, createMemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import type { Preset, Sheet } from '@/lib/api'
import { PRESETS } from '@/lib/presets'
import { printKey, type Print } from '@/lib/prints'
import { card, sheet } from '@/lib/test-fixtures'
import { PrintPage } from '@/pages/print'

const art = (dpi: number, source = 'Anyone') => ({ id: `s${dpi}`, name: 'scan', dpi, source })
const auto = (change: Partial<Sheet> = {}) => sheet({ dpi: 600, dpi_auto: true, ...change })
const print = (change: Partial<Print> = {}): Print => ({
  id: 1,
  name: 'Riders',
  deck_id: null,
  updated_at: 0,
  preset_id: 7,
  sheet: auto(),
  slots: [
    { card: 'a', face: 0, art: null },
    { card: 'b', face: 0, art: null },
    { card: 'c', face: 0, art: null },
  ],
  cards: { a: card({ name: 'Sol Ring' }), b: card({ name: 'Opt' }), c: card({ name: 'Thought Vessel' }) },
  printed: {},
  exported: {},
  ...change,
})
const found = print({
  slots: [
    { card: 'a', face: 0, art: art(1200) },
    { card: 'b', face: 0, art: art(400, 'WillieTanner') },
    { card: 'c', face: 0, art: null },
  ],
  exported: { a: 3 },
  printed: { a: 2 },
})

function render(p: Print) {
  const client = new QueryClient()
  client.setQueryData(printKey(1), p)
  client.setQueryData(PRESETS, [{ id: 7, name: 'Default', locked: true, sheet: auto() } as Preset])
  const router = createMemoryRouter([{ path: '/prints/:id', element: <PrintPage /> }], {
    initialEntries: ['/prints/1'],
  })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
}
/** Whether the button with these words is disabled. */
const disabled = (html: string, words: string) =>
  new RegExp(`<button[^>]*disabled=""[^>]*>(?:(?!</button>).)*${words}`).test(html)

describe('the print page', () => {
  it('starts with cards that have no picture: nothing can be exported or queued', () => {
    const html = render(print())
    expect(html).toContain('Find art')
    expect(html).toContain('3 cards have no picture')
    expect(disabled(html, 'Export PDF')).toBe(true)
    expect(disabled(html, 'Add to queue')).toBe(true)
  })

  it('counts how each card ended and marks the quality and the counts', () => {
    const html = render(found)
    for (const words of ['All 3', 'Your choice 1', 'WillieTanner 1']) expect(html).toContain(words)
    expect(html).toContain('matching quality</span><span class="sr-only">, 1200 DPI')
    expect(html).toContain('lower quality</span><span class="sr-only">, 400 DPI')
    expect(html).toMatch(/Exported<\/span>3/)
    expect(html).toMatch(/, printed<\/span>2/)
    expect(disabled(html, 'Export PDF')).toBe(true)
  })

  it('starts on Scryfall art, ready to export, and says a search finds better', () => {
    const picture = { image: '/img/scryfall/a.jpg' }
    const html = render(print({ cards: { a: card(picture), b: card(picture), c: card(picture) } }))
    expect(html).toContain('Scryfall has lower quality art.')
    expect(html).toContain('Auto matches the sharpest art in the print.')
    expect(disabled(html, 'Export PDF')).toBe(false)
    for (const words of ['Not found', 'Back to Scryfall', 'All 3', 'and up']) expect(html).not.toContain(words)
  })

  it('outlines and lists the cards a search found nothing for, and still exports', () => {
    const html = render({
      ...found,
      slots: [found.slots[0]!, { card: 'c', face: 0, art: null, not_found: true }],
      cards: { ...found.cards, c: card({ name: 'Thought Vessel', image: '/img/scryfall/c.jpg' }) },
    })
    expect(html).toContain('1 card not found on MPC Autofill')
    expect(html).toContain('Not found 1')
    expect(html).toContain('Back to Scryfall')
    expect(html.match(/ring-3 ring-wait/g)).toHaveLength(1)
    expect(html).not.toContain('Scryfall has lower quality art.')
    expect(disabled(html, 'Export PDF')).toBe(false)
  })

  it('lets a whole print go, under the locked preset', () => {
    const html = render({ ...found, slots: found.slots.slice(0, 2) })
    expect(disabled(html, 'Export PDF')).toBe(false)
    expect(disabled(html, 'Add to queue')).toBe(false)
    expect(html).toContain('New preset')
    expect(html.match(/Locked by<\/span>/g)).toHaveLength(2)
  })

  it('shows a print somebody sent only to look at and export', () => {
    const html = render({ ...found, slots: found.slots.slice(0, 2), received: { from: 'marco', waiting: false } })
    expect(html).toContain('From marco')
    expect(html).toContain('Export PDF')
    for (const words of ['Find art', 'Options', 'Slot actions', 'New preset', 'Save']) expect(html).not.toContain(words)
    expect(html).not.toContain('draggable="true"')
  })
})
