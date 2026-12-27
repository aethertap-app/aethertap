import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  finishedGame,
  loadGame,
  loadStored,
  loadUnsent,
  saveGame,
  saveUnsent,
  takeGame,
  type Game,
  type StoredGame,
} from '@/lib/game'
import {
  clockThenAsk,
  endLiveGame,
  sendFinished,
  setTableGame,
  syncGames,
  takes,
  takesAnswer,
  takenClock,
} from '@/lib/game-sync'
import type { LiveGame } from '@/lib/live-games'

/** A minimal game, as the stored and the server's games are. */
const aGame = (id: string, over?: Partial<Game>): Game => ({
  id,
  format: 'commander',
  starting_life: 40,
  layout: 'two-facing',
  started_at: 1_764_000_000_000,
  turn: 1,
  active: 0,
  first: 0,
  opening: null,
  playing: true,
  monarch: null,
  initiative: null,
  turn_since: 0,
  seats: [],
  history: [],
  ...over,
})

/** A copy of a game, as the device keeps it. */
const anEntry = (game: Game, over?: Partial<StoredGame>): StoredGame => ({
  game,
  changed: 100,
  base: null,
  sent: false,
  ...over,
})

/** A live summary of a game the user hosts. */
const hosted = (device_id: string, updated_at: number): LiveGame => ({
  device_id,
  host: 'dana',
  format: 'commander',
  started_at: 1_764_000_000_000,
  updated_at,
  turn: 1,
  active: 0,
  seats: [],
  stalled: false,
  is_host: true,
  seated: false,
  can_close: true,
})

/** A stand-in for localStorage, so the pass never touches the real one. */
function stubStorage(): void {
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
}

interface Call {
  method: string
  path: string
}

/** A stand-in for fetch: every call is kept, and the handler answers it; null answers 404. */
function stubFetch(handler: (call: Call) => Response | Promise<Response> | null): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', (path: string, init: RequestInit) => {
    const call: Call = { method: init.method ?? 'GET', path: String(path) }
    calls.push(call)
    return Promise.resolve(handler(call) ?? new Response(null, { status: 404 }))
  })
  return calls
}

/** The calls that went to the live list itself. */
const lists = (calls: Call[]) => calls.filter((c) => c.method === 'GET' && c.path === '/api/games/live')

afterEach(() => {
  setTableGame(null)
  vi.unstubAllGlobals()
})

describe('the rule of taking', () => {
  it('takes the server\u2019s game when its moment is newer, the base is null, or there is no copy', () => {
    const server = aGame('g', { updated_at: 20 })
    expect(takes(server, null)).toBe(true)
    expect(takes(server, anEntry(server))).toBe(true)
    expect(takes(server, anEntry(server, { base: 10 }))).toBe(true)
    // Not newer than the base, and an old kept answer older than it: nothing is taken.
    expect(takes(server, anEntry(server, { base: 20 }))).toBe(false)
    expect(takes(server, anEntry(server, { base: 30 }))).toBe(false)
    // A state with no moment of its own takes nothing over a base.
    expect(takes(aGame('g'), anEntry(aGame('g'), { base: 10 }))).toBe(false)
  })
  it('leaves the answer of an ask when a tap was made while it ran, and takes on a 409', () => {
    const server = aGame('g', { updated_at: 20 })
    const sent = anEntry(server, { base: 10, sent: true })
    expect(takesAnswer(server, sent, false)).toBe(true)
    // A tap made while the ask ran: the copy is no longer sent, and the ask leaves the answer.
    const tapped = anEntry(server, { base: 10, sent: false })
    expect(takesAnswer(server, tapped, false)).toBe(false)
    // Only a 409 takes the server's game over unsent changes.
    expect(takesAnswer(server, tapped, true)).toBe(true)
    // An answer older than the base takes nothing, ask or 409.
    const old = anEntry(server, { base: 30, sent: true })
    expect(takesAnswer(server, old, false)).toBe(false)
    expect(takesAnswer(server, old, true)).toBe(false)
  })
})

describe('the clock after taking a game', () => {
  it('starts on an open, visible table that is playing, and waits elsewhere', () => {
    const game = aGame('g')
    expect(takenClock(game, true, 500).turn_since).toBe(500)
    // A hidden table, and a game waiting for the play button, keep the clock stopped.
    expect(takenClock(game, false, 500).turn_since).toBe(0)
    expect(takenClock({ ...game, playing: false }, true, 500).turn_since).toBe(0)
  })
})

describe('the clock when the table is shown or hidden', () => {
  it('starts before the server is asked, and stops with nothing asked', () => {
    const order: string[] = []
    const keep = (game: Game) => void order.push(game.turn_since > 0 ? 'runs' : 'stopped')
    const ask = () => void order.push('asked')
    clockThenAsk(aGame('g'), true, keep, ask)
    expect(order).toEqual(['runs', 'asked'])
    order.length = 0
    clockThenAsk(aGame('g', { turn_since: 1 }), false, keep, ask)
    expect(order).toEqual(['stopped'])
  })

  it('leaves the clock of a game that waits for the play button', () => {
    const keep = vi.fn()
    clockThenAsk(aGame('g', { playing: false }), true, keep, () => {})
    expect(keep).not.toHaveBeenCalled()
  })
})

describe('sending a finished game', () => {
  const finished = finishedGame(aGame('g'), 1)

  it('is not kept a second time when the app holds it and answers nothing', async () => {
    stubStorage()
    stubFetch(() => new Response(null, { status: 204 }))
    expect(await sendFinished(1, finished)).toBeNull()
    expect(loadUnsent(1)).toHaveLength(0)
  })

  it('waits in the unsent list with no answer, and leaves a refusal an error', async () => {
    stubStorage()
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    expect(await sendFinished(1, finished)).toBeNull()
    expect(loadUnsent(1)).toHaveLength(1)
    saveUnsent(1, [])
    stubFetch(() => new Response(null, { status: 400 }))
    await expect(sendFinished(1, finished)).rejects.toThrow()
    expect(loadUnsent(1)).toHaveLength(0)
  })
})

describe('going over all the games', () => {
  it('sends a game the server has not, and the server\u2019s moment settles the copy', async () => {
    stubStorage()
    saveGame(1, aGame('g'))
    const calls = stubFetch((call) => {
      if (call.method === 'PUT') return Response.json({ updated_at: 12 })
      // The ask for a copy missing from the stale list answers 200, and nothing is removed.
      return new Response(JSON.stringify(aGame('g', { updated_at: 12 })))
    })
    await syncGames(1, [])
    // The send carries the copy's base, left out when null, and how long ago its last change was.
    const put = calls.find((c) => c.method === 'PUT')
    expect(put?.path).toMatch(/^\/api\/games\/live\/g\?age=/)
    expect(loadStored(1, 'g')).toMatchObject({ base: 12, sent: true })
  })

  it('goes by the list that was just read, and reads no list of its own', async () => {
    stubStorage()
    const calls = stubFetch((call) => {
      if (call.method === 'GET') return new Response(JSON.stringify(aGame('g', { turn: 7, updated_at: 5 })))
      return Response.json({ updated_at: 5 })
    })
    await syncGames(1, [hosted('g', 5)])
    // No list of its own is read; the hosted game with no copy is fetched and kept.
    expect(lists(calls)).toHaveLength(0)
    expect(calls.some((c) => c.path === '/api/games/live/g')).toBe(true)
    expect(loadStored(1, 'g')).toMatchObject({ base: 5, sent: true })
    expect(loadGame(1, 'g')?.turn).toBe(7)
  })

  it('takes a game the server has that is newer than the copy', async () => {
    stubStorage()
    takeGame(1, aGame('g', { turn: 3, updated_at: 10 }), 10)
    stubFetch((call) => {
      if (call.method === 'GET') {
        return new Response(JSON.stringify(aGame('g', { turn: 7, updated_at: 20 })))
      }
      return Response.json({ updated_at: 20 })
    })
    await syncGames(1, [hosted('g', 20)])
    // The list says 20 and the copy's base is 10: the server's game is taken in place of it.
    expect(loadStored(1, 'g')).toMatchObject({ base: 20, sent: true })
    expect(loadGame(1, 'g')?.turn).toBe(7)
  })

  it('takes the server\u2019s game on a 409', async () => {
    stubStorage()
    saveGame(1, aGame('g', { turn: 1 }))
    stubFetch((call) => {
      if (call.method === 'PUT') return new Response(null, { status: 409 })
      if (call.method === 'GET') {
        return new Response(JSON.stringify(aGame('g', { turn: 7, updated_at: 30 })))
      }
      return null
    })
    await syncGames(1, [])
    expect(loadStored(1, 'g')).toMatchObject({ base: 30, sent: true })
    expect(loadGame(1, 'g')?.turn).toBe(7)
  })

  it('removes the copy on a 410', async () => {
    stubStorage()
    saveGame(1, aGame('g'))
    stubFetch((call) => (call.method === 'PUT' ? new Response(null, { status: 410 }) : null))
    await syncGames(1, [])
    expect(loadStored(1, 'g')).toBeNull()
  })

  it('removes a copy the server no longer has, on a 404', async () => {
    stubStorage()
    takeGame(1, aGame('gone'), 10)
    stubFetch(() => null)
    await syncGames(1, [])
    expect(loadStored(1, 'gone')).toBeNull()
  })

  it('sends nothing for a copy the server has, the clock alone having changed it', async () => {
    stubStorage()
    // A copy taken from the server, then the turn clock stopped and started: sent stays true.
    takeGame(1, aGame('g', { updated_at: 10 }), 10)
    const calls = stubFetch((call) => (call.method === 'PUT' ? Response.json({ updated_at: 10 }) : null))
    await syncGames(1, [hosted('g', 10)])
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('leaves the open game out of every step', async () => {
    stubStorage()
    saveGame(1, aGame('open'))
    takeGame(1, aGame('gone'), 10)
    setTableGame('open')
    const calls = stubFetch(() => null)
    await syncGames(1, [])
    setTableGame(null)
    // The open game is not sent and not asked for; the other copy is.
    expect(calls.some((c) => c.path.includes('open'))).toBe(false)
    expect(calls.some((c) => c.path.startsWith('/api/games/live/gone'))).toBe(true)
  })

  it('leaves a finished game that waits out of the pass', async () => {
    stubStorage()
    saveUnsent(1, [finishedGame(aGame('waited'), null)])
    saveGame(1, aGame('waited'))
    const calls = stubFetch(() => null)
    await syncGames(1, [hosted('waited', 5)])
    // Not sent and not fetched: the waiting game is not going on.
    expect(calls.some((c) => c.path.includes('waited'))).toBe(false)
  })

  it('looks again before writing: a copy that changed meanwhile is left', async () => {
    stubStorage()
    // The copy as it was when the pass began: sent, base 10, changed at 100.
    localStorage.setItem(
      'aethertap:game:1:g',
      JSON.stringify({ game: aGame('g', { turn: 1 }), changed: 100, base: 10, sent: true }),
    )
    stubFetch((call) => {
      if (call.method === 'GET') {
        // A tap lands while the fetch runs: the copy is no longer as it was.
        saveGame(1, aGame('g', { turn: 5 }))
        return new Response(JSON.stringify(aGame('g', { turn: 7, updated_at: 20 })))
      }
      return Response.json({ updated_at: 20 })
    })
    await syncGames(1, [hosted('g', 20)])
    // The copy is the tap's, not the server's: the pass looked again and left the answer.
    expect(loadGame(1, 'g')?.turn).toBe(5)
  })

  it('leaves the answer when the table opens on the game while the fetch runs', async () => {
    stubStorage()
    takeGame(1, aGame('g', { turn: 1 }), 10)
    stubFetch((call) => {
      if (call.method === 'GET') {
        // The table opens on the game while the fetch runs.
        setTableGame('g')
        return new Response(JSON.stringify(aGame('g', { turn: 7, updated_at: 20 })))
      }
      return Response.json({ updated_at: 20 })
    })
    await syncGames(1, [hosted('g', 20)])
    setTableGame(null)
    // The copy stays the device's: the pass left the open game to the table.
    expect(loadGame(1, 'g')?.turn).toBe(1)
  })

  it('never goes over the games twice at the same time', async () => {
    stubStorage()
    takeGame(1, aGame('g'), 10)
    // The copy is missing from the list, so the pass asks for it; the first call is still going
    // when the second is made.
    const calls = stubFetch(() => new Response(null, { status: 404 }))
    const first = syncGames(1, [])
    // The second pass finds the first going and does nothing at all.
    const second = syncGames(1, [])
    await Promise.all([first, second])
    expect(lists(calls)).toHaveLength(0)
    expect(calls).toHaveLength(1)
  })
})

describe('answers that are no server\u2019s', () => {
  it('replaces nothing with an old kept answer, older than the copy\u2019s base', async () => {
    stubStorage()
    takeGame(1, aGame('newer', { turn: 3, updated_at: 10 }), 10)
    stubFetch((call) => {
      if (call.method === 'GET') {
        // A kept answer in the app: the old state, with its old moment in the body.
        return new Response(JSON.stringify(aGame('newer', { turn: 3, updated_at: 10 })))
      }
      return Response.json({ updated_at: 20 })
    })
    await syncGames(1, [hosted('newer', 20)])
    // The answer's moment is not newer than the copy's base: nothing is taken.
    expect(loadStored(1, 'newer')).toMatchObject({ base: 10 })
    expect(loadGame(1, 'newer')?.turn).toBe(3)
  })

  it('removes nothing on an answer that is no 404', async () => {
    stubStorage()
    takeGame(1, aGame('gone', { turn: 3 }), 10)
    stubFetch((call) => (call.method === 'GET' ? new Response(JSON.stringify(aGame('gone', { turn: 3 }))) : null))
    await syncGames(1, [])
    expect(loadStored(1, 'gone')).toMatchObject({ base: 10 })
  })

  it('removes nothing with no answer from the server', async () => {
    stubStorage()
    takeGame(1, aGame('g'), 10)
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    await syncGames(1, [])
    expect(loadStored(1, 'g')).toMatchObject({ base: 10, sent: true })
  })
})

describe('ending a live game', () => {
  it('answers the saved game when the server keeps the end', async () => {
    stubStorage()
    takeGame(1, aGame('g'), 10)
    stubFetch((call) => (call.method === 'POST' ? Response.json({ id: 1, device_id: 'g', winner: 2 }) : null))
    const saved = await endLiveGame(1, { device_id: 'g' }, 2)
    expect(saved?.winner).toBe(2)
  })

  it('waits on the device when ending a sent game gets no answer', async () => {
    stubStorage()
    // A game the server has, with a copy on this device that is sent.
    takeGame(1, aGame('g', { turn: 4 }), 10)
    // The end fails with no answer from the server.
    stubFetch((call) => (call.method === 'POST' ? Promise.reject(new TypeError('Failed to fetch')) : null))
    const saved = await endLiveGame(1, { device_id: 'g' }, 2)
    // The window is told the game is kept on this device, the copy goes, and the finished game waits.
    expect(saved).toBeNull()
    expect(loadStored(1, 'g')).toBeNull()
    const waiting = loadUnsent(1)
    expect(waiting).toHaveLength(1)
    expect(waiting[0]?.device_id).toBe('g')
    expect(waiting[0]?.winner).toBe(2)
    expect(waiting[0]?.turns).toBe(4)
  })

  it('leaves a refusal of the end an error', async () => {
    stubStorage()
    takeGame(1, aGame('g'), 10)
    // The end is refused with a 400, a refusal rather than a wait.
    stubFetch((call) => (call.method === 'POST' ? new Response(null, { status: 400 }) : null))
    await expect(endLiveGame(1, { device_id: 'g' }, null)).rejects.toThrow()
    // Nothing waits and the copy stays, so the error is the caller's to show.
    expect(loadUnsent(1)).toHaveLength(0)
    expect(loadStored(1, 'g')).not.toBeNull()
  })
})
