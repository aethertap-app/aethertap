import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { GameClock, PlayingNow } from '@/components/live-games'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LIVE_GAMES, type LiveGame, type LiveSeat } from '@/lib/live-games'

/** A seat for the board tests. */
const aSeat = (name: string, over?: Partial<LiveSeat>): LiveSeat => ({
  name,
  life: 20,
  out: false,
  deck_name: null,
  commanders: [],
  colour: 'slate',
  art: null,
  counters: [],
  games: null,
  wins: null,
  ...over,
})

/** A game going on, with the standing and moments the board tests need varied. */
const goingOn = (device_id: string, updated_at: number, over?: Partial<LiveGame>): LiveGame => ({
  device_id,
  host: 'zed',
  format: 'commander',
  started_at: 1_764_000_000_000,
  updated_at,
  turn: 3,
  active: 0,
  stalled: false,
  is_host: true,
  seated: false,
  can_close: true,
  seats: [aSeat('Ana'), aSeat('Bren', { life: 0, out: true })],
  ...over,
})

/** The Playing now panel as it renders with the given live games. */
function renderBoard(games: LiveGame[]): string {
  const client = new QueryClient()
  client.setQueryData(LIVE_GAMES, games)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>
          <PlayingNow />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const count = (html: string, re: RegExp) => (html.match(re) ?? []).length

describe('Playing now', () => {
  it('shows only while a game goes on', () => {
    expect(renderBoard([])).toBe('')
    expect(renderBoard([goingOn('g1', 10)])).toContain('Playing now')
  })

  it('shows the game changed last large on top, and every game in the list under it', () => {
    const html = renderBoard([goingOn('g1', 101, { turn: 4 }), goingOn('g2', 102, { turn: 7 })])
    expect(count(html, /to play/g)).toBe(1)
    expect(html).toContain('Turn 7, Ana to play')
    // The list holds the large one too.
    expect(count(html, /Turn 7/g)).toBe(2)
    expect(count(html, /Turn 4/g)).toBe(1)
  })

  it('counts the games the user hosts up to ten, and past it', () => {
    const hosted = (n: number) => Array.from({ length: n }, (_, i) => goingOn(`g${i}`, i))
    const sits = goingOn('sits', 1, { is_host: false, seated: true })
    expect(renderBoard([...hosted(3), sits])).toContain('>3 of 10<')
    expect(renderBoard(hosted(12))).toContain('>12 of 10<')
  })

  it('says which games the server does not have yet', () => {
    expect(renderBoard([goingOn('g1', 10)])).not.toContain('Not sent yet')
    expect(renderBoard([goingOn('g1', 10, { pending: true })])).toContain('Not sent yet')
    expect(renderBoard([goingOn('g1', 10, { unsent: true })])).toContain('Not sent yet')
  })

  it('gives the host Resume, End and Discard, and an admin who sits in it End and Discard but no Resume', () => {
    const host = renderBoard([goingOn('g1', 10)])
    expect(host).toContain('>Resume<')
    expect(host).toContain('>End<')
    expect(host).toContain('>Discard<')
    const admin = renderBoard([goingOn('g1', 10, { is_host: false, seated: true })])
    expect(admin).not.toContain('>Resume<')
    expect(admin).toContain('>End<')
    expect(admin).toContain('>Discard<')
  })

  it('gives a seated user who may not close the game no buttons at all', () => {
    const html = renderBoard([goingOn('g1', 10, { is_host: false, can_close: false, seated: true })])
    expect(html).not.toContain('>Resume<')
    expect(html).not.toContain('>End<')
    expect(html).not.toContain('>Discard<')
    expect(html).not.toContain('End or discard this game')
    // The game still shows, with its seats.
    expect(html).toContain('Playing now')
    expect(html).toContain('Ana')
  })

  it('turns on the seat whose turn it is, and says Out on one that is out', () => {
    const html = renderBoard([goingOn('g1', 10)])
    // The Badge of the seat to play, and the word on the seat that is out.
    expect(html).toContain('>Turn</span>')
    expect(html).toContain('>Out</span>')
    expect(html).toContain('Ana')
    expect(html).toContain('Bren')
  })

  it('shows the counters above 0 on each seat, read only', () => {
    const html = renderBoard([
      goingOn('g1', 10, {
        seats: [
          aSeat('Ana', {
            counters: [
              { kind: 'treasure', name: '', value: 3 },
              { kind: 'food', name: '', value: 0 },
            ],
          }),
        ],
      }),
    ])
    expect(html).toContain('treasure: 3')
    expect(html).not.toContain('food: 0')
  })

  it('shows a win percentage, and the commander and record under the tile', () => {
    const html = renderBoard([
      goingOn('g1', 10, {
        seats: [aSeat('Ana', { commanders: ['Ur-Dragon'], games: 12, wins: 9 })],
      }),
    ])
    // The chip carries the percentage, and under the tile the commander and the record: wins first.
    expect(html).toContain('>75%<')
    expect(html).toContain('>Ur-Dragon<')
    expect(html).toContain('9 W / 3 L')
  })

  it('shows no chip and no record for a seat whose user holds no saved games', () => {
    const html = renderBoard([goingOn('g1', 10, { seats: [aSeat('Ana', { commanders: ['Ghip'] })] })])
    // The commander still shows; nothing of a record, and never a zero percentage.
    expect(html).toContain('>Ghip<')
    expect(html).not.toMatch(/\d%</)
    expect(html).not.toContain(' W / ')
  })

  it('gives a row Resume to its host, and a named menu for End and Discard', () => {
    const html = renderBoard([goingOn('g1', 102), goingOn('g2', 101)])
    // One in the large game and one in each row; in a row, closing goes through the menu button.
    expect(count(html, />Resume</g)).toBe(3)
    expect(count(html, /End or discard this game/g)).toBe(2)
    // A game the user only sits in offers neither, and says whose it is.
    const both = renderBoard([
      goingOn('g1', 102),
      goingOn('g2', 101, { is_host: false, can_close: false, seated: true }),
    ])
    expect(count(both, /End or discard this game/g)).toBe(1)
    expect(both).toContain('Hosted by zed')
  })
})

describe('Spectate games', () => {
  const theirs = (id: string, at: number, over?: Partial<LiveGame>) =>
    goingOn(id, at, { is_host: false, can_close: false, ...over })

  it('lists other people\u2019s games apart from the user\u2019s own, each with Watch and nothing else', () => {
    const html = renderBoard([goingOn('mine', 10), theirs('a', 9), theirs('b', 8)])
    const [own, spectate] = html.split('Spectate games', 2)
    expect(own).toContain('Resume')
    expect(own).not.toContain('Watch')
    expect(count(html, /aria-label="Watch zed\u2019s game"/g)).toBe(2)
    expect(spectate).not.toContain('Resume')
    expect(spectate).not.toContain('End or discard this game')
  })

  it('stands without Playing now while the user has no game of their own', () => {
    const html = renderBoard([theirs('a', 9)])
    expect(html).toContain('Spectate games')
    expect(html).not.toContain('Playing now')
  })

  it('keeps many games inside a box that scrolls by itself', () => {
    const html = renderBoard(Array.from({ length: 40 }, (_, i) => theirs(`g${i}`, 100 - i)))
    expect(count(html, /aria-label="Watch /g)).toBe(40)
    expect(html).toContain('overflow-y-auto')
  })

  it('lets an admin end or discard a game they only watch, and says when it stopped', () => {
    const html = renderBoard([theirs('a', 9, { can_close: true, stalled: true })])
    expect(html).toContain('aria-label="End or discard this game"')
    expect(html).toContain('No change for a day')
  })
})

describe('the running clock', () => {
  afterEach(() => vi.useRealTimers())
  it('draws the game\u2019s length and holds its own second', () => {
    // One minute and five seconds past the start reads 01:05, and nothing else is drawn.
    vi.useFakeTimers()
    vi.setSystemTime(1_764_000_065_000)
    expect(renderToStaticMarkup(<GameClock startedAt={1_764_000_000_000} />)).toBe('01:05')
  })
})
