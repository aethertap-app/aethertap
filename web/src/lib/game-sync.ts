/** Going over all the games the user hosts, in step between this device and the server: what this
 * device keeps and what the server keeps. One function, called with the user's id and the list
 * that was just read, when Home or Games opens, when the browser comes online, and whenever the
 * live list is read again; never twice at the same time, and never for the game whose table is
 * open. */

import { ApiError, api } from '@/lib/api'
import {
  clearGame,
  finishedGame,
  loadGames,
  loadStored,
  loadUnsent,
  markSent,
  pauseTurn,
  pushUnsent,
  readGame,
  resumeTurn,
  takeGame,
  waitsForRetry,
  writerId,
  type FinishedGame,
  type Game,
  type SavedGame,
  type StoredGame,
} from '@/lib/game'
import type { LiveGame } from '@/lib/live-games'

/** Whether a pass goes on now: never twice at the same time. */
let running = false

/** The game whose table is open, if any: a pass leaves it to the table and its sender. */
let open: string | null = null

/** Says which game the table has open, for a pass to leave it alone. */
export function setTableGame(id: string | null): void {
  open = id
}

/** Whether the server's game is taken in place of the device's copy: when its moment is larger
 * than the copy's base, when the copy has no base, or when there is no copy. An old kept answer in
 * the app, older than the copy's base, replaces nothing. */
export function takes(server: Game, copy: StoredGame | null): boolean {
  if (copy === null) return true
  if (copy.base === null) return true
  const moment = server.updated_at
  return moment !== undefined && moment > copy.base
}

/** Whether the answer of an ask is taken in place of the device's copy: the rule of taking holds,
 * and an ask only while the copy is still sent, the tap-less copy the ask went for; a tap made
 * while the ask ran, the copy no longer sent, leaves the answer. A 409 is a conflict: it takes the
 * server's game over unsent changes too. */
export function takesAnswer(server: Game, copy: StoredGame | null, conflict: boolean): boolean {
  if (!takes(server, copy)) return false
  return conflict || (copy !== null && copy.sent)
}

/** The clock a taken game runs with: readGame stops it, and the table's effect that starts it runs
 * only for a new id; on an open, visible table that is playing, it starts again. */
export function takenClock(game: Game, visible: boolean, at: number = Date.now()): Game {
  return visible && game.playing ? resumeTurn(game, at) : game
}

/** The table is shown or hidden: the turn clock starts or stops at once, and only then the server is
 * asked for a newer game, so a server that hangs never holds the clock. */
export function clockThenAsk(game: Game, visible: boolean, keep: (game: Game) => void, ask: () => void): void {
  const next = visible && game.playing ? resumeTurn(game) : pauseTurn(game)
  if (next !== game) keep(next)
  if (visible) ask()
}

/** Looks again before a write: the game is not the open one any more, and the copy is still as it
 * was when the ask began, `changed` the same. */
function stillOurs(userId: number, gameId: string, changed: number | null): boolean {
  if (gameId === open) return false
  const now = loadStored(userId, gameId)
  return (now?.changed ?? null) === changed
}

/** The query a send carries: the copy's base, left out when null, and how long ago its last change
 * was made, in ms. A device never sends a time of its own, only how long ago. */
function sendQuery(entry: StoredGame): URLSearchParams {
  const query = new URLSearchParams()
  if (entry.base !== null) query.set('base', String(entry.base))
  query.set('age', String(Math.max(0, Date.now() - entry.changed)))
  return query
}

/** Takes the server's game at its address in place of the device's copy, when the rule of taking
 * holds. It looks again before writing: the game is not the open one, the copy is still as it was
 * when the ask began, and the answer's moment is the one that takes. */
async function takeServer(userId: number, gameId: string, changed: number | null): Promise<void> {
  try {
    const answer = await api<unknown>(`/api/games/live/${gameId}`)
    const game = readGame(answer)
    if (game === null) return
    if (!stillOurs(userId, gameId, changed)) return
    const copy = loadStored(userId, gameId)
    if (!takes(game, copy)) return
    takeGame(userId, game, game.updated_at ?? null)
  } catch {
    // No answer: the copy stays as it is.
  }
}

/** Sends one stored game by the rules of the sender, and settles the copy by the answer: a 200
 * makes the server's moment the copy's base and the copy sent while its state is still the one
 * stored; a 409 takes the server's game in place of the copy; a 410 removes it; any other refusal
 * or no answer leaves it to be tried again next pass. Answers whether the server was reached
 * either way: a refusal is an answer, no answer and a server error of 500 and above wait. */
async function sendStored(userId: number, entry: StoredGame): Promise<boolean> {
  const changed = entry.changed
  try {
    const answer = await api<{ updated_at: number }>(`/api/games/live/${entry.game.id}?${sendQuery(entry)}`, {
      method: 'PUT',
      body: { ...entry.game, writer: writerId() },
    })
    if (stillOurs(userId, entry.game.id, changed)) {
      markSent(userId, entry.game.id, answer.updated_at, changed)
    }
    return true
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      // The game went on on another device: the server's takes the copy in place of it.
      await takeServer(userId, entry.game.id, changed)
      return true
    }
    if (error instanceof ApiError && error.status === 410) {
      // Closed on another device: the copy goes.
      if (stillOurs(userId, entry.game.id, changed)) clearGame(userId, entry.game.id)
      return true
    }
    return error instanceof ApiError && error.status < 500
  }
}

/** Sends one stored game by the pass's own rules, and answers whether the server was reached. */
export async function sendStoredGame(userId: number, gameId: string): Promise<boolean> {
  const entry = loadStored(userId, gameId)
  return entry === null ? true : sendStored(userId, entry)
}

/** Sends a game finished at the table. Answers the saved game, or null when it waits on this device:
 * in the unsent list, or among the app's own waiting changes, which answer nothing. */
export async function sendFinished(userId: number, game: FinishedGame): Promise<SavedGame | null> {
  try {
    return (await api<SavedGame | undefined>('/api/games', { method: 'POST', body: game })) ?? null
  } catch (error) {
    if (!waitsForRetry(error)) throw error
    pushUnsent(userId, game)
    return null
  }
}

/** Ends a live game, as the board ends it. A game on this device alone is kept through the
 * finished game and the waiting list. The server's game whose copy holds changes the server has
 * not sends them first, by the pass's own send, so the end keeps them; without an answer the end
 * cannot go either, and the finished game waits like a game on this device alone. And the end
 * itself, when it fails with no answer and a copy is on this device, waits the same way. Answers
 * the saved game the server kept, or null when the finished game waits on this device. */
export async function endLiveGame(
  userId: number | null,
  game: { device_id: string; unsent?: boolean },
  winner: number | null,
): Promise<SavedGame | null> {
  if (game.unsent) {
    // A game on this device alone: it is kept through the finished game and the waiting list.
    if (userId !== null) {
      const entry = loadStored(userId, game.device_id)
      if (entry !== null) {
        // The clock stops before the game is built, so a turn being played counts in its time.
        pushUnsent(userId, finishedGame(pauseTurn(entry.game), winner))
        clearGame(userId, game.device_id)
      }
    }
    return null
  }
  if (userId !== null) {
    const entry = loadStored(userId, game.device_id)
    if (entry !== null && !entry.sent) {
      // The server has the game but not this device's changes: the copy goes first, by the
      // pass's own send, so the end keeps them. Without an answer the end cannot go either,
      // and the finished game waits like a game on this device alone.
      const reached = await sendStoredGame(userId, game.device_id)
      if (!reached) {
        pushUnsent(userId, finishedGame(pauseTurn(entry.game), winner))
        clearGame(userId, game.device_id)
        return null
      }
    }
  }
  try {
    return await api<SavedGame>(`/api/games/live/${game.device_id}/end`, { method: 'POST', body: { winner } })
  } catch (error) {
    // The end went with no answer: when a copy is on this device the finished game waits like
    // the others, and the window says it is kept on this device. Any other error stays an error.
    if (userId !== null && waitsForRetry(error)) {
      const entry = loadStored(userId, game.device_id)
      if (entry !== null) {
        pushUnsent(userId, finishedGame(pauseTurn(entry.game), winner))
        clearGame(userId, game.device_id)
        return null
      }
    }
    throw error
  }
}

/** One pass over all the games, by the list that was just read: what this device has that the
 * server has not is sent and the server decides; what the server has that is newer than the copy
 * is taken by the rule of taking; a copy the server no longer has is asked for and removed on a
 * 404. The open game and the ids of the finished games that wait are left out of every step. */
async function pass(userId: number, list: LiveGame[]): Promise<void> {
  const waiting = new Set(loadUnsent(userId).map((g) => g.device_id))
  // 1. Every stored game with changes the server has not: sent by the rules above.
  for (const entry of loadGames(userId)) {
    if (entry.game.id === open || waiting.has(entry.game.id) || entry.sent) continue
    await sendStored(userId, entry)
  }
  // 2. Every game the user hosts in the list whose moment differs from the copy's base, or that
  // has no copy: fetched and kept by the rule of taking. A copy with changes of its own is left
  // to the send above, and the server decides.
  for (const game of list) {
    if (!game.is_host || game.device_id === open || waiting.has(game.device_id)) continue
    const entry = loadStored(userId, game.device_id)
    if (entry !== null && (entry.sent === false || entry.base === game.updated_at)) continue
    await takeServer(userId, game.device_id, entry?.changed ?? null)
  }
  // 3. A copy that was sent before and is missing from the list: asked for; on 404 the copy goes.
  const ids = new Set(list.map((g) => g.device_id))
  for (const entry of loadGames(userId)) {
    if (entry.game.id === open || waiting.has(entry.game.id) || entry.base === null || ids.has(entry.game.id)) {
      continue
    }
    try {
      await api<unknown>(`/api/games/live/${entry.game.id}`)
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && stillOurs(userId, entry.game.id, entry.changed)) {
        clearGame(userId, entry.game.id)
      }
    }
  }
}

/** Goes over all the games the user hosts, by the list that was just read. Never twice at the
 * same time, and never for the game whose table is open. */
export async function syncGames(userId: number, list: LiveGame[]): Promise<void> {
  if (running) return
  running = true
  try {
    await pass(userId, list)
  } catch {
    // Nothing a pass finds may break the page: the next pass tries again.
  } finally {
    running = false
  }
}
