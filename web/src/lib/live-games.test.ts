import { describe, expect, it, vi } from 'vitest'

import {
  LiveSender,
  SEND_RETRY_MS,
  SEND_THROTTLE_MS,
  atGameLimit,
  boardGames,
  ended,
  noBuffer,
  queued,
  type LiveGame,
  type LiveSeat,
  ordered,
} from '@/lib/live-games'
import { loadStored, saveGame, type Game, type Seat, type StoredGame } from '@/lib/game'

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

/** A stand-in for localStorage, so the sender never touches the real one. */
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

/** A sender with nothing to act on a conflict or a refusal with. */
const quietHooks = { onConflict: () => undefined, onRefused: () => undefined }

/** One seat of a live summary. */
const aLiveSeat = (name: string, over?: Partial<LiveSeat>): LiveSeat => ({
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

/** A seat of a stored game, as the table keeps it. */
const aStoredSeat = (name: string, life: number): Seat => ({
  who: null,
  name,
  colour: 'slate',
  art: null,
  deck: null,
  commanders: [],
  life,
  poison: 0,
  tax: [],
  out: false,
  out_by: null,
  mana: { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 },
  pool: [],
  watch: [],
  damage: [],
  counters: [],
  time_ms: 0,
})

/** A stored game with two seats. */
const aStoredGame = (id: string, over?: Partial<Game>): Game => ({
  ...aGame(id),
  seats: [aStoredSeat('Ana', 12), aStoredSeat('Bren', 40)],
  ...over,
})

describe('the board\u2019s list', () => {
  it('shows the copy\u2019s state for a game whose copy is not sent, keeping the seats\u2019 records', () => {
    const summary = aLive('g', 20, {
      turn: 2,
      seats: [aLiveSeat('Ana', { life: 10, games: 12, wins: 9 }), aLiveSeat('Bren', { games: 3, wins: 1 })],
    })
    const entry: StoredGame = { game: aStoredGame('g', { turn: 5 }), changed: 50, base: 20, sent: false }
    const [shown] = boardGames([summary], [entry], new Set(), 'dana')
    // The copy's state shows: the seats' life, the turn, and the moment the copy changed.
    expect(shown?.pending).toBe(true)
    expect(shown?.updated_at).toBe(50)
    expect(shown?.turn).toBe(5)
    expect(shown?.seats[0]?.life).toBe(12)
    expect(shown?.seats[0]?.name).toBe('Ana')
    // The seats' records stay the summary's.
    expect(shown?.seats[0]?.games).toBe(12)
    expect(shown?.seats[0]?.wins).toBe(9)
    expect(shown?.seats[1]?.games).toBe(3)
    // A game the server has whose copy is sent: the server's summary stands, and no pending.
    const [kept] = boardGames([summary], [{ ...entry, sent: true }], new Set(), 'dana')
    expect(kept).toBe(summary)
    expect(kept?.pending).toBeUndefined()
  })
  it('leaves the ids of the finished games that wait out', () => {
    const games = [aLive('g1', 10), aLive('g2', 9)]
    const waiting = new Set(['g1'])
    expect(boardGames(games, [], waiting, 'dana').map((g) => g.device_id)).toEqual(['g2'])
    // A stored copy of a waiting game is not shown either.
    const stored: StoredGame[] = [{ game: aStoredGame('g1'), changed: 1, base: null, sent: false }]
    expect(boardGames([], stored, waiting, 'dana')).toEqual([])
    // A game on this device alone shows with `unsent` on it.
    const alone = boardGames(
      [],
      [{ game: aStoredGame('solo'), changed: 1, base: null, sent: false }],
      new Set(),
      'dana',
    )
    expect(alone.map((g) => g.device_id)).toEqual(['solo'])
    expect(alone[0]?.unsent).toBe(true)
  })
})

describe('the limit of ten games', () => {
  const hosted = (n: number) => Array.from({ length: n }, (_, i) => aLive(`g${i}`, i))
  it('is reached by the tenth game the user hosts, not by the ones they only sit in', () => {
    expect(atGameLimit(hosted(9))).toBe(false)
    expect(atGameLimit([...hosted(9), aLive('other', 9, { is_host: false, seated: true })])).toBe(false)
    expect(atGameLimit(hosted(10))).toBe(true)
  })
  it('counts the games the user hosts on the server and the copies the server does not have yet, each once', () => {
    const nine = hosted(9)
    // The board's list holds a game once: a copy of a game the server answers is not beside it.
    expect(atGameLimit(nine)).toBe(false)
    // A game on this device alone is one more, and the tenth reaches the limit.
    expect(atGameLimit([...nine, aLive('alone', 999, { unsent: true })])).toBe(true)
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

describe('the order of the games going on', () => {
  it('puts the ones the user hosts first, each group by its newest change', () => {
    const games = [
      aLive('sits', 99, { is_host: false, seated: true }),
      aLive('old', 1),
      aLive('new', 9),
      aLive('sits-old', 2, { is_host: false, seated: true }),
    ]
    expect(ordered(games).map((g) => g.device_id)).toEqual(['new', 'old', 'sits', 'sits-old'])
    // The input stays as it was.
    expect(games[0]?.device_id).toBe('sits')
  })
})

describe('LiveSender', () => {
  it('holds a game while paused and sends the newest once it goes on', async () => {
    vi.useFakeTimers()
    stubStorage()
    const sent: string[] = []
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      sent.push(String(init.body))
      return Promise.resolve(Response.json({ updated_at: 5 }))
    })
    const sender = new LiveSender(1, 'one', quietHooks)
    sender.pause()
    sender.push({ turn: 1 } as Game)
    sender.push({ turn: 2 } as Game)
    await vi.advanceTimersByTimeAsync(SEND_THROTTLE_MS * 2)
    expect(sent).toEqual([])
    sender.resume()
    await vi.advanceTimersByTimeAsync(SEND_THROTTLE_MS)
    expect(sent).toHaveLength(1)
    // The state carries the writer, and it is the newest game that went.
    expect(JSON.parse(sent[0] ?? '{}')).toMatchObject({ turn: 2 })
    expect(JSON.parse(sent[0] ?? '{}')).toHaveProperty('writer')
    sender.dispose()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('tries a send that got no answer again', async () => {
    vi.useFakeTimers()
    stubStorage()
    let tries = 0
    vi.stubGlobal('fetch', () => {
      tries++
      return tries === 1
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve(Response.json({ updated_at: 7 }))
    })
    const sender = new LiveSender(1, 'one', quietHooks)
    sender.push(aGame('g'))
    await vi.advanceTimersByTimeAsync(SEND_THROTTLE_MS)
    expect(tries).toBe(1)
    // No answer: the newest is kept and tried again every ten seconds.
    await vi.advanceTimersByTimeAsync(SEND_RETRY_MS)
    expect(tries).toBe(2)
    sender.dispose()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('hands a 409 over and goes on', async () => {
    vi.useFakeTimers()
    stubStorage()
    let conflicts = 0
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { turn?: number }
      return body.turn === 1
        ? Promise.resolve(new Response(null, { status: 409 }))
        : Promise.resolve(Response.json({ updated_at: 9 }))
    })
    const sender = new LiveSender(1, 'one', {
      onConflict: () => conflicts++,
      onRefused: () => undefined,
    })
    saveGame(1, aGame('g'))
    sender.push({ ...aGame('g'), turn: 1 })
    await vi.advanceTimersByTimeAsync(SEND_THROTTLE_MS)
    expect(conflicts).toBe(1)
    // The sender is not stopped by it: the state that lost goes, and a newer one sends after.
    sender.push({ ...aGame('g'), turn: 2 })
    await vi.advanceTimersByTimeAsync(SEND_THROTTLE_MS)
    expect(conflicts).toBe(1)
    // The 200 settled the copy: the server's moment is its base, and it is sent.
    expect(loadStored(1, 'g')).toMatchObject({ base: 9, sent: true })
    sender.dispose()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('stops and reports a 410', async () => {
    vi.useFakeTimers()
    stubStorage()
    const refused: number[] = []
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(null, { status: 410 })))
    const sender = new LiveSender(1, 'one', {
      onConflict: () => undefined,
      onRefused: (status) => refused.push(status),
    })
    sender.push(aGame('g'))
    await vi.advanceTimersByTimeAsync(SEND_THROTTLE_MS)
    expect(refused).toEqual([410])
    // The sender is stopped for good: nothing more sends.
    sender.push(aGame('g'))
    await vi.advanceTimersByTimeAsync(SEND_THROTTLE_MS * 2)
    expect(refused).toEqual([410])
    sender.dispose()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('sends what still waits when the table closes', async () => {
    vi.useFakeTimers()
    stubStorage()
    const sent: string[] = []
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      sent.push(String(init.body))
      return Promise.resolve(Response.json({ updated_at: 3 }))
    })
    const sender = new LiveSender(1, 'one', quietHooks)
    sender.push({ ...aGame('g'), turn: 5 })
    // Closing before the throttle fires: what waits goes, once.
    sender.sendWaiting()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toHaveLength(1)
    sender.dispose()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('sends nothing on close while paused or refused', async () => {
    vi.useFakeTimers()
    stubStorage()
    let tries = 0
    vi.stubGlobal('fetch', () => {
      tries++
      return Promise.resolve(new Response(null, { status: 400 }))
    })
    const paused = new LiveSender(1, 'one', quietHooks)
    paused.pause()
    paused.push(aGame('g'))
    paused.sendWaiting()
    await vi.advanceTimersByTimeAsync(SEND_THROTTLE_MS)
    expect(tries).toBe(0)
    paused.dispose()
    // A sender a refusal stopped sends nothing on close either.
    const refusedSender = new LiveSender(1, 'two', quietHooks)
    refusedSender.push(aGame('g'))
    await vi.advanceTimersByTimeAsync(SEND_THROTTLE_MS)
    expect(tries).toBe(1)
    refusedSender.sendWaiting()
    await vi.advanceTimersByTimeAsync(SEND_THROTTLE_MS)
    expect(tries).toBe(1)
    refusedSender.dispose()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })
})
