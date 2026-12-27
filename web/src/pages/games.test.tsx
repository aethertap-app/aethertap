import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { ME, type Me } from '@/lib/api'
import {
  GAMES,
  WAITING_GAMES,
  clearGame,
  loadGame,
  newGame,
  saveGame,
  saveUnsent,
  type FinishedGame,
  type SavedGame,
  type SeatWho,
} from '@/lib/game'
import { GAME_STATS, type GameStats } from '@/lib/game-stats'
import { PLAYERS, type Players } from '@/lib/players'
import { GamesPage, History, UnsentBar, WaitingGames } from '@/pages/games'

const data: Players = {
  users: [
    { id: 1, username: 'admin' },
    { id: 2, username: 'gus' },
  ],
}

/** A stand-in for localStorage, so the screens never touch the real one. */
function stubStorage(): Map<string, string> {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
  })
  return store
}

/** The user's id, as the stored games are kept by it. */
const dana = 1

const me: Me = {
  signed_in: true,
  needs_code: false,
  must_change_password: false,
  must_set_totp: false,
  id: dana,
  username: 'dana',
  is_admin: true,
  must_choose_name: false,
  look: null,
}

const twoSeats = [
  {
    who: { kind: 'user', id: 1 } as SeatWho,
    name: 'dana',
    colour: 'slate' as const,
    art: '/img/mpc/drive-one?w=600',
    deck: { id: 7, name: 'Partner decks' },
    commanders: ['Urza, Lord High Artificer', 'Lorthos, the Tidemaker'],
  },
  {
    who: { kind: 'guest' } as SeatWho,
    name: 'Bren',
    colour: 'crimson' as const,
    art: null,
    deck: null,
    commanders: [],
  },
]

/** The Games page as it renders, with whatever the client holds. */
function renderGames(entries?: string[], stats?: GameStats) {
  const client = new QueryClient()
  client.setQueryData(ME, me)
  client.setQueryData(PLAYERS, data)
  if (stats) client.setQueryData(GAME_STATS, stats)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={entries}>
        <TooltipProvider>
          <GamesPage />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the Games page and its tabs', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('carries the Games | Statistics switch and opens on the games tab', () => {
    stubStorage()
    const html = renderGames()
    // The switch in the header, the History box, and no game goes on.
    expect(html).toContain('aria-label="Games page"')
    expect(html).toContain('>Statistics<')
    expect(html).not.toContain('Playing now')
    const history = html.indexOf('History')
    expect(history).toBeGreaterThan(-1)
    // New game stands in the header, above everything else.
    expect(html.indexOf('href="/games/new"')).toBeGreaterThan(-1)
    expect(html.indexOf('href="/games/new"')).toBeLessThan(history)
    // No statistics box is drawn on this tab.
    expect(html).not.toContain('Win rate over time')
  })
  it('keeps Statistics behind its own tab, in the address', () => {
    stubStorage()
    const html = renderGames(['/games?tab=stats'], {
      games: 1,
      wins: 1,
      draws: 0,
      by_deck: [],
      by_commander: [],
      by_month: [],
      streak: null,
      first: { games: 1, wins: 1 },
      out_by: { life: 0, poison: 0, damage: 0, forfeit: 0, unknown: 0 },
      average_minutes: 30,
      average_turns: 8,
      opponents: [],
      against_commanders: [],
    })
    expect(html).toContain('Win rate over time')
    expect(html).not.toContain('Playing now')
    expect(html).not.toContain('>History<')
    expect(html).not.toContain('>Players<')
  })
})

describe('starting a game', () => {
  it('Start game builds the game and stores it on the device', () => {
    stubStorage()
    // What the Start button does: the game from the form, stored at its own key beside the others.
    const game = newGame('commander', 40, 'four-ends', twoSeats, 1_764_000_000_000)
    saveGame(dana, game)
    const loaded = loadGame(dana, game.id)
    expect(loaded).not.toBeNull()
    expect(loaded?.id).toBe(game.id)
    expect(loaded?.format).toBe('commander')
    expect(loaded?.layout).toBe('four-ends')
    expect(loaded?.seats.map((s) => s.name)).toEqual(['dana', 'Bren'])
    // The user's seat carries the deck's art; the guest keeps their own colour.
    expect(loaded?.seats[0]?.art).toBe('/img/mpc/drive-one?w=600')
    expect(loaded?.seats[0]?.deck?.name).toBe('Partner decks')
    expect(loaded?.seats[1]?.colour).toBe('crimson')
    expect(loaded?.seats[1]?.deck).toBeNull()
    for (const s of loaded?.seats ?? []) {
      expect(s.life).toBe(40)
    }
  })
  it('clears the device\u2019s game for good', () => {
    const store = stubStorage()
    const game = newGame('standard', 20, 'two-facing', twoSeats, 1_764_000_000_000)
    saveGame(dana, game)
    clearGame(dana, game.id)
    expect(store.has(`aethertap:game:${dana}:${game.id}`)).toBe(false)
    expect(loadGame(dana, game.id)).toBeNull()
  })
})

/** One finished game waiting on the device. */
const unsentGame: FinishedGame = {
  device_id: 'game-unsent',
  format: 'commander',
  starting_life: 40,
  layout: 'two-facing',
  started_at: 1_764_000_000,
  ended_at: 1_764_003_600,
  turns: 12,
  winner: 0,
  first_seat: 0,
  seats: [],
}

/** What the page's own pass over the waiting games leaves, for UnsentBar and History. */
function unsent(over?: { waiting?: number; refused?: number; message?: string | null }) {
  return {
    waiting: over?.waiting ?? 0,
    refused: over?.refused ?? 0,
    message: over?.message ?? null,
    saving: false,
    save: () => {},
  }
}

describe('the line about games waiting to be saved', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('says one game waits and offers Save now', () => {
    const html = renderToStaticMarkup(<UnsentBar unsent={unsent({ waiting: 1 })} />)
    expect(html).toContain('1 game waiting to be saved on the server')
    expect(html).toContain('>Save now<')
    // The old words are gone for good.
    expect(html).not.toContain('waiting to be sent')
    expect(html).not.toContain('Send now')
  })
  it('counts more than one', () => {
    const html = renderToStaticMarkup(<UnsentBar unsent={unsent({ waiting: 2 })} />)
    expect(html).toContain('2 games waiting to be saved on the server')
  })
  it('says nothing when no game is waiting', () => {
    expect(renderToStaticMarkup(<UnsentBar unsent={unsent()} />)).toBe('')
  })
  it('says why a refused game could not be saved', () => {
    const html = renderToStaticMarkup(<UnsentBar unsent={unsent({ refused: 1, message: 'the server said no' })} />)
    expect(html).toContain('1 game could not be saved: the server said no')
  })
  it('stands on the page itself once the device holds a waiting game', () => {
    stubStorage()
    saveUnsent(dana, [unsentGame])
    const html = renderGames()
    expect(html).toContain('1 game waiting to be saved on the server')
    expect(html).toContain('>Save now<')
    expect(html).not.toContain('Send now')
  })
})

const savedGame: SavedGame = {
  id: 1,
  device_id: 'game-one',
  format: 'commander',
  starting_life: 40,
  layout: 'two-facing',
  started_at: 1_764_000_000,
  ended_at: 1_764_000_754,
  turns: 12,
  winner: 0,
  host: 'dana',
  can_delete: true,
  seats: [
    {
      seat: 0,
      user: 1,
      name: 'dana',
      deck: 7,
      deck_name: 'Partner decks',
      commanders: ['Urza, Lord High Artificer'],
      life: 5,
      poison: 0,
      out: false,
      out_by: null,
      counters: [
        { kind: 'poison', name: '', value: 0 },
        { kind: 'tax', name: '', value: 2 },
      ],
      time_ms: 760000,
    },
    {
      seat: 1,
      user: null,
      name: 'Bren',
      deck: null,
      deck_name: null,
      commanders: [],
      life: 0,
      poison: 10,
      out: true,
      out_by: 'poison',
      counters: [{ kind: 'poison', name: '', value: 10 }],
      time_ms: 0,
    },
  ],
}

/** The History section as it renders once the games have arrived. */
function renderHistory(games: SavedGame[], waiting?: ReturnType<typeof unsent>) {
  const client = new QueryClient()
  client.setQueryData(GAMES, games)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <History unsent={waiting} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

describe('the History section', () => {
  it('lists a game with its winner, players, format, length and turns', () => {
    const html = renderHistory([savedGame])
    // Dana is the winning seat, and the table and the phone list both say so.
    expect(html).toContain('dana won')
    expect(html).toContain('Commander')
    expect(html).toContain('12 turns')
    // The length is the ended moment less the started: 754 s is 12:34.
    expect(html).toContain('12:34')
    // The players sit as names; the deck's name is never shown. What each led with waits on hover.
    expect(html).toContain('Bren')
    expect(html).not.toContain('Partner decks')
    // The host may delete it, in both views.
    expect((html.match(/aria-label="Delete this game"/g) ?? []).length).toBe(2)
  })
  it('marks a draw and hides Delete when the user may not delete', () => {
    const html = renderHistory([{ ...savedGame, winner: null, can_delete: false }])
    expect(html).toContain('Draw')
    expect(html).not.toContain('Delete this game')
  })
  it('says there are no games yet', () => {
    expect(renderHistory([])).toContain('No games yet')
  })
  it('says "1 turn" for a one-turn game', () => {
    const html = renderHistory([{ ...savedGame, turns: 1 }])
    expect(html).toContain('1 turn')
    expect(html).not.toContain('1 turns')
  })
  it('keeps the line about waiting games in its own bar', () => {
    const html = renderHistory([savedGame], unsent({ waiting: 1 }))
    expect(html).toContain('1 game waiting to be saved on the server')
    expect(html).toContain('>Save now<')
    expect(renderHistory([savedGame], unsent())).not.toContain('Save now')
  })
})

/** The Waiting for you box as it renders for gus once the games have arrived. */
function renderWaiting(games: SavedGame[]) {
  const client = new QueryClient()
  client.setQueryData(WAITING_GAMES, games)
  client.setQueryData(PLAYERS, data)
  client.setQueryData(ME, { username: 'gus' })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <WaitingGames />
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

describe('the games waiting for the user', () => {
  const [first, second] = savedGame.seats
  const waiting: SavedGame = {
    ...savedGame,
    seats: [first!, { ...second!, user: 2, name: 'gus', deck_name: 'Superfriends', commanders: ['Atraxa'] }],
  }
  it('shows nothing while no game waits', () => {
    expect(renderWaiting([])).toBe('')
  })
  it('says who won, who saved it and what the user played, with both answers', () => {
    const html = renderWaiting([waiting])
    expect(html).toContain('Waiting for you')
    expect(html).toContain('dana won')
    expect(html).toContain('Saved by dana')
    expect(html).toContain('You played Superfriends · Atraxa')
    // In both views, the table and the phone's list.
    expect((html.match(/aria-label="Accept: dana won/g) ?? []).length).toBe(2)
    expect((html.match(/aria-label="Discard: dana won/g) ?? []).length).toBe(2)
  })
  it('offers Accept all only for more than one game', () => {
    expect(renderWaiting([waiting])).not.toContain('Accept all')
    expect(renderWaiting([waiting, { ...waiting, id: waiting.id + 1 }])).toContain('Accept all')
  })
  it('leaves out who saved it once that user is gone, and says when no deck was named', () => {
    const html = renderWaiting([
      { ...waiting, host: null, seats: [first!, { ...waiting.seats[1]!, deck_name: null, commanders: [] }] },
    ])
    expect(html).not.toContain('Saved by')
    expect(html).toContain('You played no deck')
  })
})
