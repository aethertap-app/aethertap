/** Games going on, kept live on the server: the summaries everyone seated watches, the games on
 * this device alone beside them, and the latest-wins sender that keeps a game in progress on the
 * server. Pure where it can be, so the tests can drive it. */

import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'

import { ApiError, api, queryClient, useMe } from '@/lib/api'
import {
  loadGames,
  loadStored,
  loadUnsent,
  markSent,
  writerId,
  type Game,
  type SeatCounter,
  type StoredGame,
} from '@/lib/game'
import { syncGames } from '@/lib/game-sync'

/** One seat of a live game as the summary answers it: the name, life and out the tile shows, the
 * deck name and commanders, the colour and art the tile is drawn in, and the counters above 0.
 * Never the whole seat. */
export interface LiveSeat {
  name: string
  life: number
  out: boolean
  deck_name: string | null
  commanders: string[]
  colour: string
  art: string | null
  /** The counters the seat carries, with their values; the card shows the ones above 0. */
  counters: SeatCounter[]
  /** The seat user's games across their accepted saved game seats, and the wins among them; null
   * for a guest, an unclaimed seat, or a user with no saved games. */
  games: number | null
  wins: number | null
}

/** A live game as the summary answers it: enough to draw its card and watch it, and never the
 * full state to a user who is not the host. */
export interface LiveGame {
  device_id: string
  /** The host's name. */
  host: string
  format: string
  started_at: number
  updated_at: number
  turn: number
  /** The seat whose turn it is. */
  active: number
  seats: LiveSeat[]
  /** No change for a day. */
  stalled: boolean
  /** Whether the signed-in user hosts this game. */
  is_host: boolean
  /** Whether one of the game's seats is claimed by the signed-in user. */
  seated: boolean
  /** Whether the signed-in user may end or discard this game: the host, or an admin. */
  can_close: boolean
  /** Whether the game is on this device alone: the server does not have it, the board's End keeps
   * it through the finished game and the waiting list, and Discard removes the device's copy. */
  unsent?: boolean
  /** Whether the server has the game but not this device's changes: the board shows the copy's
   * state, the newest changes, with the seats' records kept. */
  pending?: boolean
}

export const LIVE_GAMES = ['live-games'] as const

/** Whether the signed-in user has a part in a game: hosts it or sits in it. The rest are theirs to watch. */
export const isMine = (game: LiveGame) => game.is_host || game.seated

/** How many live games one user may host at once; the server refuses the next one. */
export const LIVE_GAMES_MAX = 10

/** Whether the signed-in user hosts as many live games as they may. */
export const atGameLimit = (games: LiveGame[]) => games.filter((g) => g.is_host).length >= LIVE_GAMES_MAX

/** The server's live list alone: every live game the signed-in user may see, their own and other
 * people's, newest change first. Refreshed every five seconds while the page is visible, so the
 * panel watches the game as it is played; a `repeat` of false reads it once and no more, for a
 * page that needs it only as it is. The table reads it as it is, without the device's copies
 * beside it. */
export function useLiveList(repeat = true) {
  return useQuery({
    queryKey: LIVE_GAMES,
    queryFn: () => api<LiveGame[]>('/api/games/live'),
    refetchInterval: repeat ? 5000 : false,
    refetchIntervalInBackground: false,
  })
}

/** The server's list with the device's games beside it, for Home, Games and New game: the games
 * the server has whose copy is not sent show the copy's state with `pending` on it, the games on
 * this device alone show with `unsent` on it, and the finished games that wait are left out. */
export function useLiveGames() {
  const list = useLiveList()
  const me = useMe()
  const userId = me.data?.id ?? null
  const username = me.data?.username ?? ''
  // The games go over to the server each time the list has been read, also when it is the same as
  // before, and when the browser comes online; the pass itself is never run twice at the same
  // time. The move of the old keys runs before any page reads the storage, at the app's gate.
  const data = list.data
  const readAt = list.dataUpdatedAt
  useEffect(() => {
    if (userId === null || readAt === 0) return
    void syncGames(userId, data ?? [])
  }, [data, readAt, userId])
  useEffect(() => {
    if (userId === null) return
    const online = () => void syncGames(userId, queryClient.getQueryData<LiveGame[]>(LIVE_GAMES) ?? [])
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [userId])
  const server = data ?? []
  const merged =
    userId === null
      ? server
      : boardGames(server, loadGames(userId), new Set(loadUnsent(userId).map((g) => g.device_id)), username)
  return { ...list, data: merged }
}

/** The board's list: the server's games, each one whose copy is not sent showing the copy's state
 * with `pending` on it and the seats' records kept; the games on this device alone beside them
 * with `unsent` on them; the ids of the finished games that wait left out, for they are not going
 * on. Never changes the inputs. */
export function boardGames(server: LiveGame[], stored: StoredGame[], waiting: Set<string>, host: string): LiveGame[] {
  const byId = new Map(stored.map((e) => [e.game.id, e]))
  const merged = server
    .filter((g) => !waiting.has(g.device_id))
    .map((g) => {
      const entry = byId.get(g.device_id)
      return entry !== undefined && !entry.sent ? pendingLiveGame(g, entry) : g
    })
  const ids = new Set(server.map((g) => g.device_id))
  const alone = stored.filter((e) => !ids.has(e.game.id) && !waiting.has(e.game.id)).map((e) => deviceLiveGame(e, host))
  return [...merged, ...alone]
}

/** A game in the server's list whose copy is not sent: the board shows the copy's state, this
 * device's newest changes, with the seats' records from the summary kept, and `pending` on it. */
function pendingLiveGame(summary: LiveGame, entry: StoredGame): LiveGame {
  return {
    ...summary,
    updated_at: entry.changed,
    turn: entry.game.turn,
    active: entry.game.active,
    seats: summary.seats.map((seat, i) => {
      const own = entry.game.seats[i]
      if (own === undefined) return seat
      return {
        ...seat,
        name: own.name,
        life: own.life,
        out: own.out,
        deck_name: own.deck?.name ?? null,
        commanders: own.commanders,
        colour: own.colour,
        art: own.art,
        counters: own.counters,
      }
      // The seat's games and wins stay the summary's.
    }),
    pending: true,
  }
}

/** A stored game on this device that the server does not have, as the board shows it: built from
 * the stored state, with `unsent` on it. */
function deviceLiveGame(entry: StoredGame, host: string): LiveGame {
  return {
    device_id: entry.game.id,
    host,
    format: entry.game.format,
    started_at: entry.game.started_at,
    updated_at: entry.changed,
    turn: entry.game.turn,
    active: entry.game.active,
    seats: entry.game.seats.map((s) => ({
      name: s.name,
      life: s.life,
      out: s.out,
      deck_name: s.deck?.name ?? null,
      commanders: s.commanders,
      colour: s.colour,
      art: s.art,
      counters: s.counters,
      games: null,
      wins: null,
    })),
    stalled: false,
    is_host: true,
    seated: true,
    can_close: true,
    unsent: true,
  }
}

/** Orders games the way the board walks them: the ones the user hosts, then the ones they sit in,
 * each group by its newest change first; games at the same moment keep the
 * order they came in. */
export function ordered(games: LiveGame[]): LiveGame[] {
  const standing = (g: LiveGame) => (g.is_host ? 0 : 1)
  return games.toSorted((a, b) => standing(a) - standing(b) || b.updated_at - a.updated_at)
}

/** The latest-wins sender's buffer: only the newest game waiting to be sent is kept. A refusal (a
 * status below 500) stops the sender for good; a send that gets no answer keeps the newest to try
 * again. */
export interface SendBuffer {
  /** The newest game waiting to be sent, or null when nothing waits. */
  pending: Game | null
  /** The refusal that stopped the sender, or null while it can still send. */
  refused: string | null
}

/** A buffer with nothing waiting and nothing refused. */
export const noBuffer: SendBuffer = { pending: null, refused: null }

/** Queues the newest game: it replaces whatever waited, so only the newest is ever sent. A sender
 * a refusal stopped queues nothing more. */
export function queued(buf: SendBuffer, game: Game): SendBuffer {
  return buf.refused === null ? { pending: game, refused: null } : buf
}

/** How a send ended: one that went through, one with no answer that waits to be tried again, or a
 * refusal with the message the table shows. */
export type SendEnd = 'done' | 'later' | { refused: string }

/** Folds how a send ended into the buffer: one that went through empties it, one with no answer
 * keeps the newest waiting, and a refusal stops the sender for good. */
export function ended(buf: SendBuffer, end: SendEnd): SendBuffer {
  if (buf.refused !== null) return buf
  if (end === 'done') return { pending: null, refused: null }
  if (end === 'later') return buf
  return { pending: null, refused: end.refused }
}

/** How long the sender waits between sends, and between retries after a send with no answer. */
export const SEND_THROTTLE_MS = 1000
export const SEND_RETRY_MS = 10_000

/** What a send ends with, for the table to act on: a 409 hands over to the table, which takes the
 * server's game in place of its own and the sender goes on; a refusal, a 410 above all, stops the
 * sender for good and is handed to the table with the server's words. */
export interface SenderHooks {
  /** A 409: the game went on on another device and the server's is newer. The sender is not
   * stopped by it. */
  onConflict: () => void
  /** A refusal with the server's words: 410 closes the game on another device, and the rest are
   * the table's faint line under the menu. */
  onRefused: (status: number, message: string) => void
}

/** Keeps a game in progress on the server: the newest state is sent at most once a second, and a
 * send that gets no answer is kept and tried again when the browser is online and every ten
 * seconds. A send carries the copy's base and how long ago its last change was, and the state's
 * writer; a 200 makes the server's moment the copy's base and the copy sent when nothing changed
 * meanwhile. A 409 hands over and goes on; a 410 or another refusal (a status below 500) stops it
 * for good and is handed to `hooks`. The buffer rules themselves are `queued` and `ended`, pure
 * and tested; this drives them with timers. */
export class LiveSender {
  private buffer: SendBuffer = noBuffer
  private timer: ReturnType<typeof setTimeout> | null = null
  private inFlight = false
  private stopped = false
  private paused = false
  private onlineWatched = false
  private readonly userId: number
  private readonly deviceId: string
  private readonly hooks: SenderHooks
  private readonly onOnline = () => {
    void this.flush()
  }

  constructor(userId: number, deviceId: string, hooks: SenderHooks) {
    this.userId = userId
    this.deviceId = deviceId
    this.hooks = hooks
  }

  /** Queues the newest game to send; at most one send runs a second, and the newest wins. */
  push(game: Game): void {
    if (this.stopped) return
    this.buffer = queued(this.buffer, game)
    this.schedule(SEND_THROTTLE_MS)
  }

  private schedule(ms: number): void {
    if (this.timer !== null || this.stopped || this.buffer.refused !== null) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, ms)
  }

  /** Sends the newest waiting game. A 200 settles the copy; a 409 hands over and goes on; a 410
   * or another refusal stops the sender; one with no answer keeps it and tries again. */
  async flush(): Promise<void> {
    if (this.inFlight || this.stopped || this.paused) return
    const game = this.buffer.pending
    if (game === null || this.buffer.refused !== null) return
    this.inFlight = true
    try {
      const entry = loadStored(this.userId, game.id)
      // The moment of the state that is sent: the copy is sent only while it is still that one.
      const changed = entry?.changed ?? Date.now()
      const query = new URLSearchParams()
      if (entry?.base != null) query.set('base', String(entry.base))
      query.set('age', String(Math.max(0, Date.now() - changed)))
      const answer = await api<{ updated_at: number }>(`/api/games/live/${this.deviceId}?${query}`, {
        method: 'PUT',
        body: { ...game, writer: writerId() },
      })
      this.inFlight = false
      // The server kept this very state at its moment: the copy's new base; and the copy is sent
      // while nothing changed here since.
      markSent(this.userId, game.id, answer.updated_at, changed)
      if (this.buffer.pending === game) {
        // What was sent is still the newest; nothing waits.
        this.buffer = ended(this.buffer, 'done')
      } else {
        // A newer game was pushed during the send; it stays queued and sends next.
        this.schedule(SEND_THROTTLE_MS)
      }
    } catch (error) {
      this.inFlight = false
      if (error instanceof ApiError && error.status === 409) {
        // The game went on on another device: the table takes the server's in place of this one.
        // The sender is not stopped by it; the state that lost goes, and a newer one stays.
        if (this.buffer.pending === game) this.buffer = { pending: null, refused: null }
        this.hooks.onConflict()
      } else if (error instanceof ApiError && error.status < 500) {
        // A refusal: stop for good, and the table says why the game is not kept.
        this.stopped = true
        this.buffer = ended(this.buffer, { refused: error.message })
        this.hooks.onRefused(error.status, error.message)
      } else {
        // No answer: keep the newest and try again when online, and every ten seconds.
        this.buffer = ended(this.buffer, 'later')
        this.retry()
      }
    }
  }

  private retry(): void {
    if (this.stopped || this.buffer.pending === null) return
    this.schedule(SEND_RETRY_MS)
    if (typeof window !== 'undefined' && !this.onlineWatched) {
      this.onlineWatched = true
      window.addEventListener('online', this.onOnline)
    }
  }

  /** Holds every send, for while the finished game is being saved; what is pushed meanwhile waits. */
  pause(): void {
    this.paused = true
  }

  /** Goes on after `pause`, with the newest game first. One that was stopped stays stopped. */
  resume(): void {
    this.paused = false
    if (this.buffer.pending !== null) this.schedule(0)
  }

  /** Sends what still waits once, when the table closes: a last chance for the state the server
   * has not got. A sender paused, as while the finished game is being saved, or refused sends
   * nothing. */
  sendWaiting(): void {
    if (this.stopped || this.paused || this.buffer.refused !== null || this.buffer.pending === null) return
    void this.flush()
  }

  /** Stops the sender and clears its timers and listeners. */
  dispose(): void {
    this.stopped = true
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (typeof window !== 'undefined' && this.onlineWatched) {
      window.removeEventListener('online', this.onOnline)
      this.onlineWatched = false
    }
  }
}
