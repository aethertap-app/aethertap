import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { ArtViewer } from '@/components/print-art'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Slot } from '@/lib/prints'
import { card } from '@/lib/test-fixtures'

vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })

const scan = (id: string, dpi: number, language = 'EN') => ({
  id,
  name: 'Sol Ring',
  dpi,
  language,
  source: `By ${id}`,
  tags: [],
})

function render(art: Slot['art'], cards = [scan('a', 800), scan('b', 1500), scan('c', 1200, 'JA')]) {
  const client = new QueryClient()
  // The hook's key carries the language the window opens with: EN.
  client.setQueryData(['mpc', 'Sol Ring', false, 'EN'], { cards, total: cards.length })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ArtViewer
          at={0}
          slot={{ card: 'x', face: 0, art }}
          card={card({ name: 'Sol Ring', image: '/img/sol.jpg' })}
          copies={4}
          all
          onAll={() => {}}
          onChoose={() => {}}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  )
}
/** The strip's buttons in order: what each says and whether it prints. */
const strip = (html: string) =>
  [...html.matchAll(/<button[^>]*aria-label="([^"]*(?:DPI|art))" aria-pressed="(true|false)"/g)].map((m) => [
    m[1],
    m[2],
  ])

describe('ArtViewer', () => {
  it("puts Scryfall's picture first, then the scans, the sharpest first", () => {
    const html = render(null)
    expect(strip(html)).toEqual([
      ['Scryfall art', 'true'],
      ['By b, 1500 DPI', 'false'],
      ['By a, 800 DPI', 'false'],
    ])
    expect(html).toContain('2 of 3')
    expect(html).toContain('All 4 copies')
  })
  it('opens on the scan that prints now, which cannot be picked again', () => {
    const html = render(scan('a', 800))
    expect(html).toContain('/img/mpc/a.jpg?w=900')
    expect(html).toContain('Scan 2 of 2')
    expect(html).toMatch(/disabled=""[^>]*>(?:(?!<\/button>).)*Selected/)
  })
  it('still shows a printed scan the filters leave out', () => {
    const html = render(scan('c', 1200, 'JA'))
    expect(html).toContain('/img/mpc/c.jpg?w=900')
    expect(strip(html).map((s) => s[1])).toEqual(['false', 'false', 'false'])
  })
  it('offers Scryfall when there are no scans', () => {
    expect(render(null, [])).toContain('MPC Autofill has no scans of this card')
  })
})
