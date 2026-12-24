import { describe, expect, it, vi } from 'vitest'

import {
  LIVE_CARDS,
  LiveSender,
  SEND_THROTTLE_MS,
  arrangeLive,
  atGameLimit,
  deviceCopy,
  ended,
  noBuffer,
  queued,
  serverWins,
  type LiveGame,
} from '@/lib/live-games'
import type { Game } from '@/lib/game'

/** A minimal game for the buffer tests: only its id and updated_at matter. */
const aGame = (id: string, updated_at?: number): Game => ({
  id,
  format: 'commander',
  starting_life: 40,
  layout: 'two-facing',
  started_at: 1_764_000_000_000,
  ...(updated_at === undefined ? {} : { updated_at }),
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
})

/** A minimal live summary, with the standing and moments the arrangement tests need varied. */
const aLive = (device_id: string, updated_at: number, over?: Partial<LiveGame>): LiveGame => ({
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
  ...over,
})

describe('the limit of ten games', () => {
  const hosted = (n: number) => Array.from({ length: n }, (_, i) => aLive(`g${i}`, i))
  it('is reached by the tenth game the user hosts, not by the ones they only sit in', () => {
    expect(atGameLimit(hosted(9))).toBe(false)
    expect(atGameLimit([...hosted(9), aLive('other', 9, { is_host: false, seated: true })])).toBe(false)
    expect(atGameLimit(hosted(10))).toBe(true)
  })
})

describe('the latest-wins sender buffer', () => {
  it('keeps only the newest game waiting', () => {
    const a = aGame('a')
    const b = aGame('b')
    expect(queued(queued(noBuffer, a), b).pending).toBe(b)
  })
  it('keeps the newest when a send gets no answer, to try again', () => {
    const a = aGame('a')
    const buf = ended(queued(noBuffer, a), 'later')
    expect(buf.pending).toBe(a)
    expect(buf.refused).toBeNull()
  })
  it('empties the buffer when a send goes through', () => {
    const a = aGame('a')
    const buf = ended(queued(noBuffer, a), 'done')
    expect(buf.pending).toBeNull()
    expect(buf.refused).toBeNull()
  })
  it('stops for good on a refusal, and queues nothing after it', () => {
    const a = aGame('a')
    const b = aGame('b')
    const refused = ended(queued(noBuffer, a), { refused: 'no' })
    expect(refused.refused).toBe('no')
    expect(refused.pending).toBeNull()
    // A push after a refusal queues nothing, and a later end leaves it stopped.
    const after = queued(refused, b)
    expect(after).toBe(refused)
    expect(ended(after, 'later').refused).toBe('no')
  })
})

describe('choosing between the device and the server by updated_at', () => {
  it('takes the server when nothing is stored on the device', () => {
    expect(serverWins(null, aLive('g', 5))).toBe(true)
  })
  it('keeps the device when the server has no live game', () => {
    expect(serverWins(aGame('g'), null)).toBe(false)
  })
  it('takes the server when it changed after the stored game', () => {
    expect(serverWins(aGame('g', 10), aLive('g', 20))).toBe(true)
  })
  it('keeps the stored game when it changed last, or at the same moment', () => {
    expect(serverWins(aGame('g', 20), aLive('g', 10))).toBe(false)
    expect(serverWins(aGame('g', 20), aLive('g', 20))).toBe(false)
  })
  it('treats a stored game with no updated_at as old', () => {
    expect(serverWins(aGame('g'), aLive('g', 1))).toBe(true)
  })
  it('keeps the stored game when the live game is a different one', () => {
    expect(serverWins(aGame('g', 1), aLive('other', 99))).toBe(false)
  })
})

describe('the copy the table shows at a game\u2019s own address', () => {
  it('takes the device\u2019s working game when it is the game at the address', () => {
    const stored = aGame('g')
    expect(deviceCopy(stored, 'g', null)).toBe(stored)
  })
  it('takes the device\u2019s working game when the server holds nothing newer', () => {
    const stored = aGame('g', 20)
    expect(deviceCopy(stored, 'g', aLive('g', 10))).toBe(stored)
    expect(deviceCopy(stored, 'g', aLive('g', 20))).toBe(stored)
  })
  it('takes the server\u2019s when its copy changed later', () => {
    expect(deviceCopy(aGame('g', 10), 'g', aLive('g', 20))).toBeNull()
  })
  it('takes the server\u2019s when the device holds no working copy of the game', () => {
    expect(deviceCopy(null, 'g', aLive('g', 1))).toBeNull()
    expect(deviceCopy(aGame('other'), 'g', null)).toBeNull()
  })
})

describe('arrangeLive', () => {
  const ids = (games: LiveGame[]) => games.map((g) => g.device_id)

  it('walks the hosted games, then the sat-in ones, each newest first', () => {
    const games = [
      aLive('s3', 50, { is_host: false, seated: true }),
      aLive('s1', 300, { is_host: false, seated: true }),
      aLive('h1', 100),
      aLive('s2', 400, { is_host: false, seated: true }),
      aLive('h2', 200),
    ]
    const board = arrangeLive(games)
    expect(ids(board.cards)).toEqual(['h2', 'h1', 's2', 's1'])
    expect(ids(board.rows)).toEqual(['s3'])
    expect(board.stalledCards).toEqual([])
    expect(board.stalledRows).toEqual([])
  })

  it('puts the stalled ones last, in the card places the active ones leave', () => {
    const active = aLive('a1', 10)
    const hostedStalled = aLive('sh', 4, { stalled: true })
    const satStalled = aLive('s1', 9, { stalled: true, is_host: false, seated: true })
    const restStalled = aLive('s2', 2, { stalled: true, is_host: false })
    const oldest = aLive('s3', 1, { stalled: true, is_host: false })
    const games = [oldest, restStalled, active, satStalled, hostedStalled]
    const board = arrangeLive(games)
    expect(ids(board.cards)).toEqual(['a1'])
    expect(board.rows).toEqual([])
    expect(ids(board.stalledCards)).toEqual(['sh', 's1', 's2'])
    expect(ids(board.stalledRows)).toEqual(['s3'])
    // Every game appears exactly once across the four lists.
    const every = [...board.cards, ...board.rows, ...board.stalledCards, ...board.stalledRows].map((g) => g.device_id)
    expect(new Set(every).size).toBe(games.length)
    expect(every).toHaveLength(games.length)
  })

  it('splits nine games into the first cards and the rest rows, and never changes the input', () => {
    const games = Array.from({ length: 9 }, (_, i) => aLive(`g${i}`, 100 - i))
    const asked = ids(games)
    const board = arrangeLive(games)
    expect(board.cards).toHaveLength(LIVE_CARDS)
    expect(ids(board.cards)).toEqual(['g0', 'g1', 'g2', 'g3'])
    expect(ids(board.rows)).toEqual(['g4', 'g5', 'g6', 'g7', 'g8'])
    expect(board.stalledCards).toEqual([])
    expect(board.stalledRows).toEqual([])
    expect(ids(games)).toEqual(asked)
  })

  it('answers nothing when there are no games', () => {
    expect(arrangeLive([])).toEqual({ cards: [], rows: [], stalledCards: [], stalledRows: [] })
  })
})

describe('LiveSender', () => {
  it('holds a game while paused and sends the newest once it goes on', async () => {
    vi.useFakeTimers()
    const sent: string[] = []
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      sent.push(String(init.body))
      return Promise.resolve(new Response(null, { status: 204 }))
    })
    const sender = new LiveSender('one', () => undefined)
    sender.pause()
    sender.push({ turn: 1 } as Game)
    sender.push({ turn: 2 } as Game)
    await vi.advanceTimersByTimeAsync(SEND_THROTTLE_MS * 2)
    expect(sent).toEqual([])
    sender.resume()
    await vi.advanceTimersByTimeAsync(SEND_THROTTLE_MS)
    expect(sent).toEqual(['{"turn":2}'])
    sender.dispose()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })
})
