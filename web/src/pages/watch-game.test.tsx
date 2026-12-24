import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { newGame, pickDistinctColours, startGame, unclaimedSeats, type Game } from '@/lib/game'
import { LIVE_GAMES } from '@/lib/live-games'
import { WatchGame } from '@/pages/watch-game'

function renderWatch(game: Game | null) {
  const client = new QueryClient()
  client.setQueryData(['watch-game', 'g1'], game)
  client.setQueryData(LIVE_GAMES, [{ device_id: 'g1', host: 'bren' }])
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/games/watch/g1']}>
        <Routes>
          <Route path="/games/watch/:id" element={<WatchGame />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('watching a game', () => {
  const game = startGame(newGame('commander', 40, 'two-facing', unclaimedSeats(2, pickDistinctColours(2))))

  it('draws the live table under a bar with the way out, which is all there is to tap', () => {
    const html = renderWatch(game)
    expect(html).toContain('Watching bren\u2019s game')
    expect(html).toMatch(/Player [12] to play/)
    expect((html.match(/data-line="player"/g) ?? []).length).toBe(2)
    expect(html).not.toContain('data-life')
    expect(html).not.toContain('Open the game menu')
    expect(html).toContain('Leave')
  })

  it('says a game is over once it is gone', () => {
    expect(renderWatch(null)).toContain('This game has ended')
  })
})
