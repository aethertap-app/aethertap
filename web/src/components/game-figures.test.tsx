import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { YouBox, YourStats } from '@/components/game-figures'
import { GAME_STATS, type GameStats } from '@/lib/game-stats'

/** The signed-in user's statistics, as the server answers them. */
const myStats: GameStats = {
  games: 3,
  wins: 1,
  draws: 1,
  by_deck: [{ name: 'Stat deck', games: 1, wins: 1, art: null, format: 'commander' }],
  by_commander: [{ name: 'Prossh', games: 1, wins: 1, art: null, format: null }],
  by_month: [
    { month: '2025-10', games: 1, wins: 1 },
    { month: '2025-11', games: 2, wins: 0 },
  ],
  streak: { kind: 'win', count: 1 },
  first: { games: 2, wins: 1 },
  out_by: { life: 1, poison: 0, damage: 0, forfeit: 0, unknown: 1 },
  average_minutes: 45,
  average_turns: 11,
  opponents: [
    { name: 'gus', games: 2, my_wins: 0, their_wins: 1, art: null },
    { name: 'Bren', games: 1, my_wins: 1, their_wins: 0, art: null },
  ],
  against_commanders: [{ name: 'Urza', games: 1, my_wins: 0, their_wins: 1, art: null }],
}

/** The piece as it renders once the statistics have arrived. */
function render(piece: 'you' | 'stats', stats: GameStats | null): string {
  const client = new QueryClient()
  if (stats) client.setQueryData(GAME_STATS, stats)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>{piece === 'you' ? <YouBox /> : <YourStats />}</TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the You box', () => {
  it('shows the four figures, the most played commander and the way to Statistics', () => {
    const html = render('you', myStats)
    for (const word of ['Games', 'Wins', 'Win rate', 'Streak']) {
      expect(html).toContain(word)
    }
    // One win in three games is 33%, and the run is one win.
    expect(html).toContain('>33%<')
    expect(html).toContain('1 win in a row')
    expect(html).toContain('Most played')
    expect(html).toContain('Prossh')
    expect(html).toContain('Average game')
    expect(html).toContain('45 min, 11 turns')
    expect(html).toContain('href="/games?tab=stats"')
    expect(html).toContain('All your statistics')
  })

  it('says nothing played yet in one line, with no figures and no link', () => {
    const html = render('you', { ...myStats, games: 0 })
    expect(html).toContain('Nothing played yet')
    expect(html).not.toContain('Most played')
    expect(html).not.toContain('All your statistics')
    expect(html).not.toContain('Average game')
  })
})

describe('the Statistics tab', () => {
  it('shows the six figures, Won going first among them', () => {
    const html = render('stats', myStats)
    for (const word of ['Games', 'Wins', 'Draws', 'Win rate', 'Streak', 'Won going first']) {
      expect(html).toContain(word)
    }
    expect(html).toContain('>33%<')
    // The games started: one win of two.
    expect(html).toContain('of 2')
  })

  it('leaves Won going first out until a game was started', () => {
    const html = render('stats', { ...myStats, first: { games: 0, wins: 0 } })
    expect(html).not.toContain('Won going first')
    expect(html).toContain('Games')
  })

  it('lists the commanders and the decks, a deck with its format and both counts', () => {
    const html = render('stats', myStats)
    expect(html).toContain('>Commanders</h2>')
    expect(html).toContain('Prossh')
    expect(html).toContain('>Decks</h2>')
    expect(html).toContain('Stat deck')
    expect(html).toContain('Commander · 1 game · 1 win')
  })

  it('draws the months chart by its name, and the donut of how you went out', () => {
    const html = render('stats', myStats)
    // The chart draws in the browser; it is checked by its accessible name. The figures themselves
    // are tested in game-stats.test.ts.
    expect(html).toContain('aria-label="Games, wins and win rate by month"')
    expect(html).toContain('>Win rate over time</h2>')
    expect(html).toContain('Game shape')
    expect(html).toContain('Average length')
    expect(html).toContain('45 min')
    expect(html).toContain('Average turns')
    expect(html).toContain('>11</dd>')
    expect(html).toContain('How you went out')
    // One way out by life and one unknown: two games the user did not win.
    expect(html).toContain('aria-label="How you went out in 2 games you did not win"')
    expect(html).toContain('Life')
    expect(html).toContain('Unknown')
  })

  it('says nothing about going out when no game ended one', () => {
    const html = render('stats', {
      ...myStats,
      out_by: { life: 0, poison: 0, damage: 0, forfeit: 0, unknown: 0 },
    })
    expect(html).toContain('Game shape')
    expect(html).not.toContain('How you went out')
  })

  it('shows head to head as cards with the wins of both sides', () => {
    const html = render('stats', myStats)
    expect(html).toContain('Head to head')
    expect(html).toContain('Opponents')
    expect(html).toContain('Opposing commanders')
    expect(html).toContain('gus')
    expect(html).toContain('Bren')
    expect(html).toContain('Urza')
    expect(html).toContain('You 1 · they 0')
    expect(html).toContain('You 0 · they 1')
    expect(html).toContain('Your wins')
    expect(html).toContain('Their wins')
  })

  it('says so in one line when nothing has been played, with no box at all', () => {
    const html = render('stats', {
      games: 0,
      wins: 0,
      draws: 0,
      by_deck: [],
      by_commander: [],
      by_month: [],
      streak: null,
      first: { games: 0, wins: 0 },
      out_by: { life: 0, poison: 0, damage: 0, forfeit: 0, unknown: 0 },
      average_minutes: 0,
      average_turns: 0,
      opponents: [],
      against_commanders: [],
    })
    expect(html).toContain('Nothing played yet')
    expect(html).not.toContain('Win rate over time')
    expect(html).not.toContain('>Commanders')
    expect(html).not.toContain('>Decks')
    expect(html).not.toContain('Game shape')
    expect(html).not.toContain('Head to head')
  })
})
