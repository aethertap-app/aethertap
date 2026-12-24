/** Games going on, kept live on the server: the summaries everyone seated watches, the
 * latest-wins sender that keeps a game in progress on the server, and the choice between the
 * device's stored game and the server's when resuming. Pure where it can be, so the tests can
 * drive it. */

import { useQuery } from '@tanstack/react-query'

import { ApiError, api } from '@/lib/api'
import type { Game, SeatCounter } from '@/lib/game'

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
}

export const LIVE_GAMES = ['live-games'] as const

/** Whether the signed-in user has a part in a game: hosts it or sits in it. The rest are theirs to watch. */
export const isMine = (game: LiveGame) => game.is_host || game.seated

/** How many live games one user may host at once; the server refuses the next one. */
export const LIVE_GAMES_MAX = 10
export const TOO_MANY_GAMES = `You have ${LIVE_GAMES_MAX} games in progress. End or discard one to start another.`

/** Whether the signed-in user hosts as many live games as they may. */
export const atGameLimit = (games: LiveGame[]) => games.filter((g) => g.is_host).length >= LIVE_GAMES_MAX

/** Every live game the signed-in user may see, their own and other people's, newest change first. Refreshed every five
 * seconds while the page is visible, so the panel watches the game as it is played. */
export function useLiveGames() {
  return useQuery({
    queryKey: LIVE_GAMES,
    queryFn: () => api<LiveGame[]>('/api/games/live'),
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
  })
}

/** How many of the games going on the board shows as cards; the ones past it show as short rows. */
export const LIVE_CARDS = 4

/** The board's arrangement of the games going on. */
export interface LiveBoard {
  /** The games shown as cards, and the ones past them shown as short rows. */
  cards: LiveGame[]
  rows: LiveGame[]
  /** The same two for the games with no change for a day, which always come last. */
  stalledCards: LiveGame[]
  stalledRows: LiveGame[]
}

/** Orders games the way the board walks them: the ones the user hosts, then the ones they sit in,
 * each group by its newest change first; games at the same moment keep the
 * order they came in. */
function ordered(games: LiveGame[]): LiveGame[] {
  const standing = (g: LiveGame) => (g.is_host ? 0 : 1)
  return games.sort((a, b) => standing(a) - standing(b) || b.updated_at - a.updated_at)
}

/** The board's arrangement: the games going on first and the stalled ones last, the first
 * LIVE_CARDS of that whole order shown as cards and the rest as rows. Never changes the input. */
export function arrangeLive(games: LiveGame[]): LiveBoard {
  const active = ordered(games.filter((g) => !g.stalled))
  const stalled = ordered(games.filter((g) => g.stalled))
  // The stalled ones take the card places the active ones leave, then fill their own rows;
  // cards and rows hold only the active games, so no game ever appears twice.
  const freeCardPlaces = Math.max(0, LIVE_CARDS - active.length)
  return {
    cards: active.slice(0, LIVE_CARDS),
    rows: active.slice(LIVE_CARDS),
    stalledCards: stalled.slice(0, freeCardPlaces),
    stalledRows: stalled.slice(freeCardPlaces),
  }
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

/** Keeps a game in progress on the server: the newest state is sent at most once a second, and a
 * send that gets no answer is kept and tried again when the browser is online and every ten
 * seconds. A refusal (a status below 500) stops it for good and is handed to `onRefused`. The
 * buffer rules themselves are `queued` and `ended`, pure and tested; this drives them with timers. */
export class LiveSender {
  private buffer: SendBuffer = noBuffer
  private timer: ReturnType<typeof setTimeout> | null = null
  private inFlight = false
  private stopped = false
  private paused = false
  private onlineWatched = false
  private readonly deviceId: string
  private readonly onRefused: (status: number, message: string) => void
  private readonly onOnline = () => {
    void this.flush()
  }

  constructor(deviceId: string, onRefused: (status: number, message: string) => void) {
    this.deviceId = deviceId
    this.onRefused = onRefused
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

  /** Sends the newest waiting game. A refusal stops the sender; one with no answer keeps it and
   * tries again. */
  async flush(): Promise<void> {
    if (this.inFlight || this.stopped || this.paused) return
    const game = this.buffer.pending
    if (game === null || this.buffer.refused !== null) return
    this.inFlight = true
    try {
      await api(`/api/games/live/${this.deviceId}`, { method: 'PUT', body: game })
      this.inFlight = false
      if (this.buffer.pending === game) {
        // What was sent is still the newest; nothing waits.
        this.buffer = ended(this.buffer, 'done')
      } else {
        // A newer game was pushed during the send; it stays queued and sends next.
        this.schedule(SEND_THROTTLE_MS)
      }
    } catch (error) {
      this.inFlight = false
      if (error instanceof ApiError && error.status < 500) {
        // A refusal: stop for good, and the table says why the game is not kept.
        this.stopped = true
        this.buffer = ended(this.buffer, { refused: error.message })
        this.onRefused(error.status, error.message)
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

/** Whether the server's live game should win over the device's stored one when resuming: with
 * nothing stored here, the server's; with both for the same game, whichever changed last (by
 * `updated_at`, ms). A stored game without an `updated_at` is as old as old can be. */
export function serverWins(stored: Game | null, live: LiveGame | null): boolean {
  if (live === null) return false
  if (stored === null) return true
  if (live.device_id !== stored.id) return false
  return live.updated_at > (stored.updated_at ?? 0)
}

/** The copy of the game at its own address that the table shows when it opens: the device's
 * working game when it is that game and the server holds nothing newer of it, or null for the
 * server's, to be fetched from the address. A device with no working copy of the game always
 * takes the server's. */
export function deviceCopy(stored: Game | null, id: string, server: LiveGame | null): Game | null {
  if (stored !== null && stored.id === id && !serverWins(stored, server)) return stored
  return null
}
