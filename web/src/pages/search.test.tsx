import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EMPTY } from '@/lib/search-query'
import { card } from '@/lib/test-fixtures'
import { FilterSheetBody, MobileStats, SearchPage } from '@/pages/search'

/** The page as a browser of one width sees it, before the results load. */
function renderPage(q: string, phone: boolean) {
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: phone, addEventListener: () => {}, removeEventListener: () => {} }),
  })
  const client = new QueryClient()
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[q ? `/search?q=${encodeURIComponent(q)}` : '/search']}>
        <SearchPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** The open sheet's inside, as a phone shows it over the page. */
function renderSheet(draft: string) {
  const client = new QueryClient()
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <FilterSheetBody
        filters={EMPTY}
        onChange={() => {}}
        draft={draft}
        onDraft={() => {}}
        onSearch={() => {}}
        onClose={() => {}}
      />
    </QueryClientProvider>,
  )
}

describe('the search page on a phone', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('puts the search box with Search, Clear and Filters above the results', () => {
    const html = renderPage('', true)
    expect(html).toContain('aria-label="Search cards"')
    expect(html).toContain('Search')
    expect(html).toContain('Clear')
    expect(html).toContain('Filters')
    // Controls first, the results after them.
    expect(html.indexOf('aria-label="Search cards"')).toBeLessThan(html.indexOf('Search something'))
  })

  it('holds the filter panels nowhere on the page until the sheet opens', () => {
    const html = renderPage('goblin', true)
    expect(html).not.toContain('Cost and rarity')
    expect(html).not.toContain('Commanders only')
  })

  it('keeps the results statistics closed until tapped', () => {
    const html = renderToStaticMarkup(<MobileStats cards={[card()]} />)
    expect(html).toContain('Results statistics')
    expect(html).not.toContain('Statistics of currently loaded cards')
    // A 44 px touch target.
    expect(html).toContain('min-h-11')
  })
})

describe('the search page on a tablet or PC', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the filters in their column, with one query box and no Filters button', () => {
    const html = renderPage('goblin', false)
    expect(html).toContain('Cost and rarity')
    expect(html).not.toContain('Filters')
    expect((html.match(/aria-label="Search cards"/g) ?? []).length).toBe(1)
  })
})

describe('the filters sheet', () => {
  it('shows the panels, the query they build and a Search button, and scrolls', () => {
    const html = renderSheet('t:goblin')
    expect(html).toContain('Cost and rarity')
    expect(html).toContain('value="t:goblin"')
    expect(html).toContain('Search')
    expect(html).toContain('overflow-y-auto')
  })
})
