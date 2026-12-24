import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { ME } from '@/lib/api'
import { DECKS, type DeckSummary } from '@/lib/decks'
import { LIVE_GAMES } from '@/lib/live-games'
import { NEWS, type News, type StorySummary } from '@/lib/news'
import { PRINT_QUEUE, type QueuePrint } from '@/lib/print-queue'
import { HomePage } from '@/pages/home'

const deck = (id: number, updated_at: number, name = `Deck ${id}`): DeckSummary => ({
  id,
  name,
  author: 'ada',
  format: 'commander',
  updated_at,
  cards: 100,
  cover: null,
  tags: [],
})

const noNews: News = { feeds: [], stories: [], read_at: null, reading: false, failed: [] }
const story = (id: number, over: Partial<StorySummary> = {}): StorySummary => ({
  id,
  feed_id: 1,
  feed: 'EDHREC',
  title: `Story ${id}`,
  author: null,
  published_at: 1_764_000_000 - id,
  excerpt: '',
  picture: null,
  satire: false,
  ...over,
})

function renderHome({
  decks = [],
  news = noNews,
  queue = [],
  admin = true,
}: {
  decks?: DeckSummary[]
  news?: News
  queue?: QueuePrint[]
  admin?: boolean
}) {
  const client = new QueryClient()
  client.setQueryData(DECKS, decks)
  client.setQueryData(NEWS, news)
  client.setQueryData(PRINT_QUEUE, queue)
  client.setQueryData(LIVE_GAMES, [])
  client.setQueryData(ME, { signed_in: true, username: 'ada', is_admin: admin })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>
          <HomePage />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Home', () => {
  // A desktop: News shows eight stories under the first.
  beforeEach(() => vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) }))
  afterEach(() => vi.unstubAllGlobals())

  it('leads with the deck changed last, then the next four, whatever order they come in', () => {
    const html = renderHome({ decks: [1, 2, 3, 4, 5, 6].map((n) => deck(n, n)) })
    expect(html).toMatch(/<h2[^>]*>Deck 6</)
    expect(html).toContain('href="/decks/2"')
    expect(html).not.toContain('href="/decks/1"')
  })

  it('shows the whole of the longest name a deck can have', () => {
    const name = 'A deck name '.repeat(10).trim()
    expect(renderHome({ decks: [deck(1, 1, name)] })).toContain(`>${name}</h2>`)
  })

  it('with no decks offers to start one', () => {
    expect(renderHome({})).toContain('No decks yet')
  })

  it('keeps News with no feeds, and takes only an admin to add them', () => {
    const admin = renderHome({})
    expect(admin).toContain('No news feeds yet')
    expect(admin).toContain('href="/settings?tab=news"')
    const other = renderHome({ admin: false })
    expect(other).toContain('An admin can add Magic sites')
    expect(other).not.toContain('tab=news')
  })

  it('lists the stories, marks satire and names a feed that could not be read', () => {
    const html = renderHome({
      news: {
        feeds: [{ id: 1, name: 'EDHREC' }],
        stories: Array.from({ length: 12 }, (_, i) => story(i + 1, { satire: i === 2 })),
        read_at: 1_764_000_000,
        reading: false,
        failed: ['MTGGoldfish'],
      },
    })
    expect(html).toContain('Story 9<')
    expect(html).not.toContain('Story 10<')
    expect(html).toContain('All 12 stories')
    expect(html.match(/>Satire</g)).toHaveLength(1)
    expect(html).toContain('Could not read MTGGoldfish')
  })

  it('folds a long print queue under its first three', () => {
    const queue = Array.from({ length: 10 }, (_, i) => ({
      id: i + 1,
      name: `Print ${i + 1}`,
      deck_id: null,
      queued_at: i,
    }))
    const html = renderHome({ queue })
    expect(html).toContain('Print 3<')
    expect(html).not.toContain('Print 4<')
    expect(html).toContain('7 more')
  })
})
