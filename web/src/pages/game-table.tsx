import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Dice5,
  Dice6,
  Dices,
  Flag,
  Gamepad2,
  History,
  LogOut,
  Maximize,
  Moon,
  Play,
  RotateCcw,
  SkipForward,
  Sun,
  Volume2,
  VolumeX,
  X,
  type LucideIcon,
} from 'lucide-react'
import { Navigate, useParams } from 'react-router'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { HubMark, Loading } from '@/components/aethertap'
import { EndGame } from '@/components/end-game'
import { TableSeats } from '@/components/table-seats'
import { WindowHeader } from '@/components/ui/window-header'
import { inApp, tap } from '@/lib/app'
import { ApiError, api, errorText, useMe } from '@/lib/api'
import {
  advanceTurn,
  clearGame,
  finishedGame,
  keepGame,
  loadGame,
  loadGames,
  loadStored,
  pauseTurn,
  readGame,
  resumeTurn,
  rollDie,
  rollHigh,
  saveGame,
  startGame,
  tableLayout,
  takeGame,
  undoLast,
  winnerSeat,
  type Game,
  type StoredGame,
} from '@/lib/game'
import { clockThenAsk, sendFinished, setTableGame, takesAnswer, takenClock } from '@/lib/game-sync'
import {
  coinFlip,
  eventWords,
  historyTurns,
  longPressTracker,
  needsUnderline,
  openingSeenKey,
  restartGame,
  tapLife,
  useScreenWakeLock,
  useWholeScreen,
} from '@/lib/game-table'
import { useLeaveTable } from '@/lib/leave-table'
import { useLifeStarts } from '@/lib/life-starts'
import { LiveSender, useLiveList } from '@/lib/live-games'
import { holdDark } from '@/lib/look'
import { colourHex, seatPalette } from '@/lib/players'
import { playTurn, setSoundOn, soundOn } from '@/lib/turn-sound'
import { cn } from '@/lib/utils'
import { windowTitleClass } from '@/lib/window'

/** The dice of the Dice window, in the grid's order. */
type DieKey = 'd4' | 'd6' | 'd8' | 'd10' | 'd12' | 'd20' | 'custom' | 'coin'

/** One die's result while it shows: a number, or the coin's side. */
type DieValue = number | 'heads' | 'tails'

/** The sides of each die but the coin and the custom die. */
const DIE_SIDES: Record<'d4' | 'd6' | 'd8' | 'd10' | 'd12' | 'd20', number> = {
  d4: 4,
  d6: 6,
  d8: 8,
  d10: 10,
  d12: 12,
  d20: 20,
}

/** The dice of the Dice window's grid, in order. */
const DICE: readonly { key: DieKey; label: string }[] = [
  { key: 'd4', label: 'd4' },
  { key: 'd6', label: 'd6' },
  { key: 'd8', label: 'd8' },
  { key: 'd10', label: 'd10' },
  { key: 'd12', label: 'd12' },
  { key: 'd20', label: 'd20' },
  { key: 'custom', label: 'Custom' },
  { key: 'coin', label: 'Coin' },
]

/** The outline drawn for each die but the d6 (lucide has it), the coin (a circle) and the custom
 * die (a rounded square), in a 24 by 24 box, with the side count in it. */
const DIE_POLYGONS: Record<'d4' | 'd8' | 'd10' | 'd12' | 'd20', string> = {
  d4: '12,3 22,20 2,20',
  d8: '8,2 16,2 22,8 22,16 16,22 8,22 2,16 2,8',
  d10: '12,2 20,10 12,22 4,10',
  d12: '12,2 22,9.5 18.5,21 5.5,21 2,9.5',
  d20: '12,2 21,7 21,17 12,22 3,17 3,7',
}

/** How long a die's result takes the place of its icon. */
const DIE_RESULT_MS = 2000

/** What one row of the game menu window does. Facing one way is a switch: a row that toggles and
 * is kept with the game. */
type MenuAction = 'pass' | 'high-roll' | 'dice' | 'history' | 'fullscreen' | 'restart' | 'end' | 'leave'

/** The table: the whole screen, one turned tile per seat, life in the middle of each, and the
 * round menu button in a round hole cut out of the tiles where they meet. The game is the one at
 * this address: the device's working copy when it is this game, else the server's. */
export function GameTable() {
  const me = useMe()
  const { id } = useParams<{ id?: string }>()
  useLayoutEffect(holdDark, [])
  const userId = me.data?.id ?? null
  // The newest game stored for this user, read once as the page opens, for the address with no
  // game in it.
  const [stored] = useState<StoredGame | null>(() => {
    const u = me.data?.id
    if (u === null || u === undefined) return null
    return loadGames(u).reduce<StoredGame | null>(
      (newest, e) => (newest === null || e.changed > newest.changed ? e : newest),
      null,
    )
  })
  // The game shown at this address: the device's stored copy when it is this game, opened at once,
  // and filled from the server below when it is not.
  const [game, setGame] = useState<Game | null>(() => {
    const u = me.data?.id
    return u === null || u === undefined || id === undefined ? null : loadGame(u, id)
  })
  // The opening's rolls count up the first time the opening shows in this tab, never on a reload:
  // the tab's session storage remembers the opening it has already counted. Read once per table
  // mount, so the value is stable from the first render; the effect below marks it counted.
  const [countUpOpening] = useState(() => {
    if (typeof window === 'undefined' || id === undefined) return false
    try {
      return window.sessionStorage.getItem(openingSeenKey(id)) === null
    } catch {
      return true
    }
  })
  // Set when the server says no game goes on at this address.
  const [missing, setMissing] = useState(false)
  // The words of the last fetch that went wrong with anything but a 404: shown while no game is
  // on screen, and the fetch is tried again every five seconds.
  const [fetchNote, setFetchNote] = useState<string | null>(null)
  // Set when a send answers 410: the game was closed on another device, the working copy is
  // dropped, and the table says so.
  const [closedElsewhere, setClosedElsewhere] = useState(false)
  // The server's live list alone, for the table to tell the server's game and the device's apart.
  const live = useLiveList()
  // The address the server's copy was fetched for, so it is fetched once per address.
  const fetched = useRef<string | null>(null)
  // The latest game, so the hold repeat and the menu act on the game as it is now, not as it was
  // when the handler was made.
  const gameRef = useRef<Game | null>(game)
  const [panel, setPanel] = useState<'menu' | 'history' | 'dice' | 'end' | null>(null)
  // The panel open on each tile, the Profile settings or the Counters: one per tile at a time, but
  // several tiles can each hold one open.
  const [openPanels, setOpenPanels] = useState<Record<number, 'profile' | 'counters'>>({})
  // Set when the game has just been ended and kept, so closing the table does not store it again.
  const endedRef = useRef(false)
  const [restarting, setRestarting] = useState(false)
  // The winner window is put away by "Back to the table" and comes back only after another seat
  // changes.
  const [winnerHidden, setWinnerHidden] = useState(false)
  // A refusal from the server when saving, shown in the window with the game kept.
  const [saveError, setSaveError] = useState<string | null>(null)
  // While the finished game is being saved, a second tap is ignored and both Save buttons wait.
  const savingRef = useRef(false)
  const [saving, setSaving] = useState(false)
  // The server gave no answer to the finished game, which now waits on this device: the End game
  // window says so, and every way out of it leaves the table.
  const [kept, setKept] = useState(false)
  const leave = useLeaveTable()
  // The sender that keeps the game going on the server, and the refusal that stopped it, shown as
  // one faint line on the table's menu.
  const senderRef = useRef<LiveSender | null>(null)
  const [serverNote, setServerNote] = useState<string | null>(null)
  const [rolls, setRolls] = useState<{ rolls: number[]; winner: number } | null>(null)
  // The dice window keeps one result per die while it shows; the icon comes back after two
  // seconds. The custom die's sides, asked once, are kept for the game.
  const [dice, setDice] = useState<Partial<Record<DieKey, DieValue>>>({})
  const [customDieSides, setCustomDieSides] = useState<number | null>(null)
  const { starts: lifeStarts, note: noteLife, clear: clearLifeStarts } = useLifeStarts()
  const diceTimers = useRef(new Map<DieKey, ReturnType<typeof setTimeout>>())
  const rollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // One press per pointer, so two tiles can be pressed at the same time.
  const [presses] = useState(() => longPressTracker())
  const wakeSupported = useScreenWakeLock(game !== null)
  const screenCorners = useWholeScreen(game !== null)
  const [canFullscreen] = useState(
    // In the Android app the table always has the whole screen.
    () => !inApp && typeof document !== 'undefined' && typeof document.documentElement.requestFullscreen === 'function',
  )

  /** Asks the server for the game at this address and takes it in place of the device's copy by
   * the rules of taking: an ask only while the copy is still sent, a tap made while the ask ran
   * leaving the answer; a 409 takes the server's game over unsent changes too. Only one ask runs
   * at a time. With `conflict`, the table says the game went on on another device. A 409 whose
   * ask did not run or got no answer sends the game back to the sender, so the server says 409
   * again and the ask runs. */
  const askingRef = useRef(false)
  /** Pushes the game as it is to the sender: a 409 whose ask did not run or got no answer leaves
   * the state that lost out of the sender, and sending it again makes the server say 409 again. */
  const backToSender = useCallback(() => {
    const current = gameRef.current
    if (current !== null) senderRef.current?.push(current)
  }, [])
  const askServer = useCallback(
    async (conflict: boolean) => {
      if (id === undefined || userId === null) return
      if (askingRef.current) {
        // The ask did not run: a 409 dropped here would leave nothing asking until the next tap.
        if (conflict) backToSender()
        return
      }
      askingRef.current = true
      try {
        const full = readGame(await api<unknown>(`/api/games/live/${id}`))
        if (full === null) return
        if (!takesAnswer(full, loadStored(userId, id), conflict)) return
        // The clock: readGame stops it, and this table's id has not changed, so on an open,
        // visible table that is playing it starts here again.
        const clocked = takenClock(full, typeof document !== 'undefined' && document.visibilityState === 'visible')
        takeGame(userId, clocked, clocked.updated_at ?? null)
        gameRef.current = clocked
        setGame(clocked)
        if (conflict) toast('This game went on on another device')
      } catch {
        // No answer: the copy stays. A 409 whose ask got no answer leaves the state that lost
        // out of the sender too: the game as it is goes back to it, and the server says 409 again.
        if (conflict) backToSender()
      } finally {
        askingRef.current = false
      }
    },
    [id, userId, backToSender],
  )

  /** Fetches the server's game at this address for the open table, when the device holds no copy
   * of it: "This game is no longer going on" only on a 404; on anything else, the error's own
   * words, and the fetch is tried again every five seconds. */
  const fetchServerGame = useCallback(async () => {
    if (id === undefined || userId === null) return
    fetched.current = id
    // What is on screen when the fetch starts, or null while nothing is. A game that moved on
    // while the fetch ran is newer than anything it brings, and stays the one shown; the fetch is
    // not cancelled when the effect runs again, or a late answer to the list would leave the page
    // on its loading mark for good.
    const shown = gameRef.current
    try {
      const full = readGame(await api<unknown>(`/api/games/live/${id}`))
      if (full === null) {
        if (gameRef.current === null) setMissing(true)
        return
      }
      if (gameRef.current !== shown) return
      const clocked = takenClock(full, typeof document !== 'undefined' && document.visibilityState === 'visible')
      takeGame(userId, clocked, clocked.updated_at ?? null)
      gameRef.current = clocked
      setGame(clocked)
      setFetchNote(null)
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        if (gameRef.current === null) setMissing(true)
      } else if (gameRef.current === null) {
        setFetchNote(errorText(error))
      }
    }
  }, [id, userId])

  // The copy shown at this address: the device's stored copy when it is this game, opened at once;
  // the server's, fetched, when there is none. A copy that is sent asks the server for the game
  // itself, whatever the list says; a copy with unsent changes is not taken from the server: it
  // sends them, and the server decides.
  useEffect(() => {
    if (id === undefined || userId === null) return
    const entry = loadStored(userId, id)
    if (entry !== null) {
      if (gameRef.current === null) {
        gameRef.current = entry.game
        setGame(entry.game)
      }
      // The ask runs on its own turn, off the effect's.
      if (entry.sent) void (async () => askServer(false))()
      return
    }
    if (fetched.current === id) return
    void fetchServerGame()
  }, [id, userId, askServer, fetchServerGame])

  // While the table is open, a list that shows a newer updated_at than the copy's base also makes
  // it ask, every time the list is read, with only one ask running at a time.
  useEffect(() => {
    if (id === undefined || userId === null || live.dataUpdatedAt === 0) return
    const entry = loadStored(userId, id)
    if (entry === null || !entry.sent) return
    const summary = (live.data ?? []).find((g) => g.device_id === id) ?? null
    // The ask runs on its own turn, off the effect's.
    if (summary !== null && summary.updated_at > (entry.base ?? -1)) void (async () => askServer(false))()
  }, [id, userId, live.data, live.dataUpdatedAt, askServer])

  // While the fetch goes wrong with anything but a 404, it is tried again every five seconds.
  useEffect(() => {
    if (fetchNote === null) return
    const timer = setInterval(() => void fetchServerGame(), 5000)
    return () => clearInterval(timer)
  }, [fetchNote, fetchServerGame])

  // The game whose table is open: the pass over all the games leaves it to this table and its
  // sender.
  useEffect(() => {
    setTableGame(id ?? null)
    return () => setTableGame(null)
  }, [id])

  // The game is kept on the server from the moment it opens: a sender made once. A copy with
  // unsent changes sends them at once, and the server decides. A 409 answers it: the game went on
  // on another device, the table takes the server's in place of its own and says so, and the
  // sender goes on. A 410 answers it: the game was closed on another device, the working copy
  // goes, and the table says so. Closing the table sends what still waits, once.
  useEffect(() => {
    const current = gameRef.current
    if (!current || senderRef.current || userId === null) return
    const sender = new LiveSender(userId, current.id, {
      onConflict: () => void askServer(true),
      onRefused: (status, message) => {
        if (status === 410) {
          clearGame(userId, current.id)
          endedRef.current = true
          setClosedElsewhere(true)
        } else {
          setServerNote(message)
        }
      },
    })
    senderRef.current = sender
    const entry = loadStored(userId, current.id)
    if (entry !== null && !entry.sent) sender.push(current)
    return () => {
      sender.sendWaiting()
      sender.dispose()
      senderRef.current = null
    }
  }, [game?.id, userId, askServer])

  // Every timer the table started goes when it closes, and the turn clock stops with the table:
  // the time each seat has spent on its turns is kept with the game. Full screen ends with the
  // table too, by Leave or by the browser's back button. A game just ended and kept is not stored
  // again here.
  useEffect(
    () => () => {
      presses.stopAll()
      for (const t of diceTimers.current.values()) clearTimeout(t)
      if (rollTimer.current !== null) clearTimeout(rollTimer.current)
      if (document.fullscreenElement !== null) void document.exitFullscreen()
      const current = gameRef.current
      if (current !== null && !endedRef.current && userId !== null) {
        const next = pauseTurn(current)
        if (next !== current) keepGame(userId, next)
      }
    },
    [presses, userId],
  )

  // The opening at this address is now counted up in this tab: a reload shows the rolls still.
  useEffect(() => {
    if (id === undefined) return
    try {
      window.sessionStorage.setItem(openingSeenKey(id), '1')
    } catch {
      // No session storage: nothing to remember, the next mount counts it up again.
    }
  }, [id])

  // The table opens: the turn clock starts on the seat now active and the game is kept so. Time
  // while the table was closed is not counted. The clock waits for the play button while the
  // opening has not been started, so nobody loses time while seats are claimed. Starting the
  // clock is not a player's change: it is kept, and not sent by itself.
  useEffect(() => {
    const current = gameRef.current
    if (current === null || !current.playing || userId === null) return
    const next = resumeTurn(current)
    if (next === current) return
    gameRef.current = next
    setGame(next)
    keepGame(userId, next)
  }, [game?.id, userId])

  // The turn clock stops while the page is hidden and starts again when it shows. When the table
  // is shown again it also asks the server for the game itself, not by the list, which is not
  // read while the page is hidden: with nothing unsent here and something newer there, it takes
  // that.
  useEffect(() => {
    const onVis = () => {
      const current = gameRef.current
      if (current === null || userId === null) return
      const keep = (next: Game) => {
        gameRef.current = next
        setGame(next)
        keepGame(userId, next)
      }
      clockThenAsk(current, document.visibilityState === 'visible', keep, () => void askServer(false))
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [userId, askServer])

  // Escape closes the tiles' panels and the open window. A window above has taken the event when
  // it is prevented, so this leaves it to that one.
  useEffect(() => {
    if (Object.keys(openPanels).length === 0 && panel === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      setOpenPanels({})
      if (kept) leave()
      else setPanel(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openPanels, panel, kept, leave])

  /** One press on a tile: the life by `delta`, stored on the device at once. While the opening waits
   * for the play button it does nothing. */
  const tileTap = useCallback(
    (seat: number, delta: number) => {
      const current = gameRef.current
      if (!current || !current.playing || userId === null) return
      // A seat changed: the winner window may come back.
      setWinnerHidden(false)
      const next = tapLife(userId, current, seat, delta)
      noteLife(current, next)
      gameRef.current = next
      setGame(next)
      senderRef.current?.push(next)
      // A tap ends the high roll: the tiles show life again.
      if (rollTimer.current !== null) {
        clearTimeout(rollTimer.current)
        rollTimer.current = null
        setRolls(null)
      }
    },
    [userId, noteLife],
  )

  // A press applies as it lands: one on a short tap, ten on a long press and another ten every
  // half second while it is held. The press belongs to the pointer, so two tiles can be pressed
  // at the same time.
  const startPress = useCallback(
    (seat: number, pointerId: number, delta: number) => {
      presses.start(
        pointerId,
        () => {
          tap()
          tileTap(seat, delta)
        },
        () => {
          // A seat that is out cancels the press held on it: the repeat stops with the seat.
          if (gameRef.current?.seats[seat]?.out) {
            presses.cancel(pointerId)
            return
          }
          tap('press')
          tileTap(seat, delta * 10)
        },
      )
    },
    [tileTap, presses],
  )

  const endPress = useCallback((pointerId: number) => presses.end(pointerId), [presses])

  const cancelPress = useCallback((pointerId: number) => presses.cancel(pointerId), [presses])

  /** One tap on the play button starts the game: the clock starts on turn 1 with the high roll's
   * winner, and the opening is put away. The seats stay as they were, claimed or not. */
  const start = useCallback(() => {
    const current = gameRef.current
    if (!current || current.playing || userId === null) return
    const next = startGame(current)
    gameRef.current = next
    setGame(next)
    saveGame(userId, next)
    senderRef.current?.push(next)
    // The turn starts on the seat the opening lit, and the sound plays in the tap itself, which
    // is the only moment browsers let it play.
    void playTurn()
  }, [userId])

  const passTurn = useCallback(() => {
    const current = gameRef.current
    if (!current || userId === null) return
    const next = advanceTurn(current)
    gameRef.current = next
    setGame(next)
    saveGame(userId, next)
    senderRef.current?.push(next)
    // The sound plays as the turn starts on the seat now active, in the tap that passed it; a
    // pass with no seat left to pass to starts no turn and plays nothing.
    if (next !== current) void playTurn()
  }, [userId])

  /** One change from a tile's foot or windows, or the History window: the new game is kept on the
   * device at once. A change that applied nothing leaves the game as it is. */
  const applyCounter = useCallback(
    (change: (game: Game) => Game) => {
      const current = gameRef.current
      if (!current || userId === null) return
      const next = change(current)
      if (next === current) return
      // A seat changed: the winner window may come back.
      setWinnerHidden(false)
      noteLife(current, next)
      gameRef.current = next
      setGame(next)
      saveGame(userId, next)
      senderRef.current?.push(next)
    },
    [userId, noteLife],
  )

  /** Opens a tile's panel, the Profile settings or the Counters, closing whatever that tile had
   * open; `null` closes it. One panel per tile at a time, but several tiles can each hold one. */
  const setPanelFor = useCallback((seat: number, which: 'profile' | 'counters' | null) => {
    setOpenPanels((p) => {
      const next = { ...p }
      if (which === null) delete next[seat]
      else next[seat] = which
      return next
    })
  }, [])

  /** Rolls one die: its result takes the place of its icon for two seconds, then the icon comes
   * back. The custom die rolls with the sides given, or with the ones kept for the game. */
  const rollDice = useCallback(
    (key: DieKey, sides?: number | null) => {
      let value: DieValue
      if (key === 'coin') {
        value = coinFlip()
      } else {
        const n = sides ?? (key === 'custom' ? customDieSides : DIE_SIDES[key])
        if (n === null || n === undefined) return
        value = rollDie(n)
      }
      setDice((d) => ({ ...d, [key]: value }))
      const pending = diceTimers.current.get(key)
      if (pending) clearTimeout(pending)
      diceTimers.current.set(
        key,
        setTimeout(() => {
          diceTimers.current.delete(key)
          setDice((d) => {
            const rest = { ...d }
            delete rest[key]
            return rest
          })
        }, DIE_RESULT_MS),
      )
    },
    [customDieSides],
  )

  const highRoll = useCallback(() => {
    const current = gameRef.current
    if (!current) return
    setRolls(rollHigh(current.seats.length))
    if (rollTimer.current !== null) clearTimeout(rollTimer.current)
    rollTimer.current = setTimeout(() => setRolls(null), 4000)
    setPanel(null)
  }, [])

  const doRestart = useCallback(() => {
    const current = gameRef.current
    if (!current || userId === null) return
    const next = restartGame(userId, current)
    gameRef.current = next
    setGame(next)
    // Restart keeps the live game: the restarted state is sent to the same device id.
    senderRef.current?.push(next)
    setRestarting(false)
    setPanel(null)
    setOpenPanels({})
    setRolls(null)
    clearLifeStarts()
  }, [userId, clearLifeStarts])
  /** Ends the game by sending it to the server to be kept. A send that gets no answer waits on the
   * device and is sent later, and the owner lands on Games; a refusal keeps the game and
   * the window says why it could not be saved. A second tap while it runs is ignored. */
  const saveFinished = useCallback(
    async (winner: number | null) => {
      const current = gameRef.current
      if (!current || userId === null || savingRef.current) return
      savingRef.current = true
      setSaving(true)
      // Ending the game stops keeping it live: the save below drops the live game on the server,
      // and the sender must not send the state again after it, unless the save is refused.
      senderRef.current?.pause()
      // The clock stops before the game is built, so the turn being played counts in its time.
      const finished = finishedGame(pauseTurn(current), winner)
      setSaveError(null)
      try {
        const saved = await sendFinished(userId, finished)
        if (saved === null) {
          // No answer: the finished game waits on the device and is sent later.
          savingRef.current = false
          setSaving(false)
          endedRef.current = true
          clearGame(userId, current.id)
          setKept(true)
          setPanel('end')
          return
        }
        // The answer can hold another winner than the one sent: the game was already ended.
        if (saved.winner !== winner) {
          const name = saved.winner === null ? null : saved.seats.find((s) => s.seat === saved.winner)?.name
          toast(
            name === undefined || name === null
              ? 'This game was already ended. It was a draw.'
              : `This game was already ended. ${name} won.`,
          )
        }
      } catch (error) {
        savingRef.current = false
        setSaving(false)
        if (error instanceof ApiError && error.status === 410) {
          // The game was discarded elsewhere: the copy goes, and the table says so.
          clearGame(userId, current.id)
          endedRef.current = true
          setClosedElsewhere(true)
          return
        }
        // A refusal: the game stays on the device, and the window says why.
        setSaveError(errorText(error))
        senderRef.current?.resume()
        return
      }
      // The game is kept; closing the table must not store it again with the clock stopped.
      endedRef.current = true
      clearGame(userId, current.id)
      setPanel(null)
      leave()
    },
    [userId, leave],
  )

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void document.documentElement.requestFullscreen()
  }

  if (id === undefined) {
    // /games/table with no address: the device's newest stored game's address, or Games.
    return <Navigate to={stored !== null ? `/games/table/${stored.game.id}` : '/games'} replace />
  }
  if (missing) {
    // The server has no game at this address: a plain line and the way back.
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-surface font-sans text-ink">
        <p className="text-sm text-ink-dim">This game is no longer going on</p>
        <Button onClick={leave}>Back to Games</Button>
      </div>
    )
  }
  if (fetchNote !== null && !game) {
    // The fetch went wrong with anything but a 404: the error's own words, and the way back while
    // it is tried again every five seconds.
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-surface font-sans text-ink">
        <p className="text-sm text-ink-dim">{fetchNote}</p>
        <Button onClick={leave}>Back to Games</Button>
      </div>
    )
  }
  if (!game) {
    // The game at this address is being fetched.
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-surface font-sans text-ink">
        <Loading label="Opening the game" />
      </div>
    )
  }
  if (tableLayout(game) === null) return <Navigate to="/games" replace />
  // The opening waits for the play button while the game is not playing: the rolls show in place
  // of the life, the winner lit, and the middle button becomes the play mark. A roll from the
  // menu's High roll shows over it, with its own timer.
  const waiting = !game.playing
  const showRoll = rolls ?? (waiting ? game.opening : null)
  // The seat that wins when exactly one seat is not out, or null while the game has none.
  const winner = winnerSeat(game)
  /** A tap beside the middle button's window closes it. The box that centres the window covers the
   * whole screen, so the tap lands on that box itself; one inside the window lands on its content. */
  const closePanel = () => (kept ? leave() : setPanel(null))
  const closeOutside = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) closePanel()
  }

  const runMenu = (action: MenuAction) => {
    if (action === 'pass') {
      passTurn()
      setPanel(null)
    } else if (action === 'high-roll') highRoll()
    else if (action === 'dice') setPanel('dice')
    // Fullscreen is a switch, so the window stays open over it.
    else if (action === 'fullscreen') toggleFullscreen()
    else if (action === 'restart') {
      setPanel(null)
      setRestarting(true)
    } else if (action === 'history') setPanel('history')
    else if (action === 'end') setPanel('end')
    else if (action === 'leave') leave()
  }

  const layer = (
    <div className="fixed inset-0 z-50 bg-surface font-sans text-ink">
      <TableSeats
        game={game}
        roll={showRoll}
        lifeStarts={lifeStarts}
        openPanels={openPanels}
        screenCorners={screenCorners}
        controls={{
          countUp: countUpOpening,
          onPassTurn: passTurn,
          onOpenPanel: setPanelFor,
          onPress: startPress,
          onTap: tileTap,
          onPressEnd: endPress,
          onPressCancel: cancelPress,
          onCounter: applyCounter,
        }}
        // Before the game starts the middle button is the play mark: one tap starts it. From then on it is
        // Aethertap's mark, its card upright, and tapped while the Game window it opens is showing.
        middle={(hub) =>
          waiting ? (
            <button
              type="button"
              aria-label={`Start the game, ${game.seats[game.first]?.name ?? ''} goes first`}
              onClick={start}
              className="play-pulse grid place-items-center rounded-full bg-accent text-primary-foreground shadow-raised hover:bg-accent-hi focus-visible:outline-2 focus-visible:outline-accent"
              style={{ width: hub, height: hub }}
            >
              <Play className="size-6" aria-hidden />
            </button>
          ) : (
            <button
              type="button"
              aria-label="Open the game menu"
              aria-expanded={panel === 'menu'}
              onClick={() => setPanel('menu')}
              className="grid place-items-center rounded-full border-2 border-accent bg-ground hover:border-accent-hi focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              style={{ width: hub, height: hub }}
            >
              <HubMark tapped={panel === 'menu'} className="size-[82%]" />
            </button>
          )
        }
      />
      {/* The windows sit in their own layer above the tiles, so opening one never moves them. Each
          closes by its X, a tap outside or Escape. */}
      {panel === 'menu' ? (
        <div className="absolute inset-0 z-30">
          {/* The tiles sit under a plum layer while the window is open, so it reads on a quiet
              ground. */}
          <div className="backdrop-in absolute inset-0 bg-ground/70" />
          <div className="absolute inset-0 flex items-center justify-center p-4" onClick={closeOutside}>
            <GameMenuWindow
              canFullscreen={canFullscreen}
              wakeSupported={wakeSupported}
              serverNote={serverNote}
              onAction={runMenu}
              onClose={() => setPanel(null)}
            />
          </div>
        </div>
      ) : panel !== null ? (
        <div className="absolute inset-0 z-30 flex items-center justify-center p-4" onClick={closeOutside}>
          {panel === 'history' ? (
            <HistoryWindow game={game} onUndo={() => applyCounter(undoLast)} onClose={() => setPanel(null)} />
          ) : panel === 'dice' ? (
            <DiceWindow
              customSides={customDieSides}
              dice={dice}
              onRoll={rollDice}
              onSides={(sides) => {
                setCustomDieSides(sides)
                rollDice('custom', sides)
              }}
              onClose={() => setPanel(null)}
            />
          ) : (
            <div className="window-in flex max-h-full w-75 max-w-full flex-col overflow-hidden rounded-card border border-line bg-surface shadow-overlay">
              <TableWindowHeader
                icon={Flag}
                title="End game"
                closeLabel="Close the end of the game"
                onClose={closePanel}
              />
              <EndGame
                seats={game.seats}
                error={saveError}
                busy={saving}
                kept={kept}
                onSave={saveFinished}
                onDone={leave}
              />
            </div>
          )}
        </div>
      ) : null}
      {winner !== null && !winnerHidden && !kept ? (
        // One seat is left: the table says who won, in a window that reads straight rather than
        // turned like the tiles, and offers to keep the game or carry on at the table.
        <div className="backdrop-in absolute inset-0 z-40 flex items-center justify-center bg-surface/70 p-4">
          <div className="window-in flex flex-col items-center gap-4 rounded-card border border-line bg-raised p-5 shadow-overlay">
            <span className="text-center text-lg font-medium text-ink">{game.seats[winner]?.name} wins</span>
            {saveError ? <p className="text-center text-xs text-bad">{saveError}</p> : null}
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => saveFinished(winner)} disabled={saving}>
                Save game
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setWinnerHidden(true)
                  setSaveError(null)
                }}
              >
                Back to the table
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      {closedElsewhere ? (
        // The game was closed on another device: the working copy is dropped and the table says
        // so, with the way back to Games.
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-surface/70 p-4">
          <div className="flex flex-col items-center gap-4 rounded-card border border-line bg-raised p-5 shadow-overlay">
            <span className="text-center text-lg font-medium text-ink">This game was closed on another device</span>
            <Button onClick={leave}>Back to Games</Button>
          </div>
        </div>
      ) : null}
      <AlertDialog open={restarting} onOpenChange={setRestarting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restart the game?</AlertDialogTitle>
            <AlertDialogDescription>
              Every life goes back to {game.starting_life}, the counters and the history empty, and the turn back to 1.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={doRestart}>Restart</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
  // The layer is portalled to the body so it covers the sidebar, which paints over the main
  // area's stacking context. Without a DOM, as in the tests, it paints in place.
  return typeof document === 'undefined' ? layer : createPortal(layer, document.body)
}

/** One die's outline: the lucide d6 where it exists, the coin as a circle, the custom die as a
 * rounded square, and the rest as a simple drawn outline with the side count in it. */
function DieIcon({ dieKey, sides }: { dieKey: DieKey; sides: number | null }) {
  if (dieKey === 'd6') return <Dice6 className="size-7 text-ink" aria-hidden />
  if (dieKey === 'coin')
    return (
      <svg
        viewBox="0 0 24 24"
        className="size-7 text-ink"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        aria-hidden
      >
        <circle cx="12" cy="12" r="9" />
      </svg>
    )
  const count = dieKey === 'custom' ? sides : DIE_SIDES[dieKey]
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-7 text-ink"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      aria-hidden
    >
      {dieKey === 'custom' ? (
        <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
      ) : (
        <polygon points={DIE_POLYGONS[dieKey]} />
      )}
      {count !== null && count !== undefined ? (
        <text x="12" y="15" textAnchor="middle" fontSize="7" fill="currentColor" stroke="none">
          {count}
        </text>
      ) : null}
    </svg>
  )
}

/** The Dice window: d4 to d20, a custom die and the coin as outline icons in a grid. Tapping one
 * rolls it: its result takes the place of its icon for about two seconds, then the icon comes
 * back. The custom die asks once for its number of sides, kept for the game. The coin shows a
 * heads or tails icon, never a word, and spins when tossed; under reduced motion it fades
 * instead. */
function DiceWindow({
  customSides,
  dice,
  onRoll,
  onSides,
  onClose,
}: {
  customSides: number | null
  dice: Partial<Record<DieKey, DieValue>>
  onRoll: (key: DieKey) => void
  onSides: (sides: number) => void
  onClose: () => void
}) {
  // The window opens on the grid of dice and the coin; the custom die asks for its sides only
  // when tapped and none are set yet.
  const [asking, setAsking] = useState(false)
  const [draft, setDraft] = useState('')
  const draftValue = Number(draft)
  const draftValid = draft.trim() !== '' && Number.isInteger(draftValue) && draftValue >= 2 && draftValue <= 1000
  // Each toss re-keys the coin so its spin starts again.
  const [toss, setToss] = useState(0)
  return (
    <div className="window-in w-80 max-w-full overflow-hidden rounded-card border border-line bg-surface shadow-overlay">
      <TableWindowHeader icon={Dices} title="Dice" closeLabel="Close the dice" onClose={onClose} />
      {asking ? (
        <div className="flex items-center gap-1.5 p-1.5">
          <Input
            type="number"
            inputMode="numeric"
            min={2}
            max={1000}
            step={1}
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="2 to 1000"
            aria-label="The custom die's number of sides"
            className="h-11"
          />
          <Button
            size="sm"
            disabled={!draftValid}
            onClick={() => {
              onSides(draftValue)
              setAsking(false)
            }}
          >
            Set
          </Button>
          <Button size="sm" variant="outline" onClick={() => setAsking(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-4 gap-1.5 p-1.5">
          {DICE.map((die) => {
            const result = dice[die.key]
            return (
              <button
                key={die.key}
                type="button"
                aria-label={die.key === 'coin' ? 'Toss the coin' : `Roll the ${die.label}`}
                onClick={() => {
                  if (die.key === 'custom' && customSides === null) {
                    setAsking(true)
                    return
                  }
                  if (die.key === 'coin') setToss((t) => t + 1)
                  onRoll(die.key)
                }}
                className="flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-card border border-line px-1 py-1 hover:bg-accent/25 focus-visible:outline-2 focus-visible:outline-accent"
              >
                <span className="flex h-8 items-center justify-center">
                  {result === undefined ? (
                    <DieIcon dieKey={die.key} sides={customSides} />
                  ) : typeof result === 'number' ? (
                    <span
                      className={cn(
                        'text-2xl leading-none font-medium text-ink tabular-nums',
                        needsUnderline(result) && 'underline',
                      )}
                    >
                      {result}
                    </span>
                  ) : (
                    <span key={toss} className={cn('flex items-center justify-center', toss > 0 && 'coin-toss')}>
                      {result === 'heads' ? (
                        <Sun className="size-6 text-ink" aria-hidden />
                      ) : (
                        <Moon className="size-6 text-ink" aria-hidden />
                      )}
                      {/* The word is for screen readers only; the icon is all the eye sees. */}
                      <span className="sr-only">{result}</span>
                    </span>
                  )}
                </span>
                <span className="text-2xs tracking-wide text-ink-faint uppercase">{die.label}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** The bar of a window over the table, as every window of the app wears it: the violet icon, the small
 * capitals and the X. */
function TableWindowHeader({
  icon,
  title,
  closeLabel,
  onClose,
}: {
  icon: LucideIcon
  title: string
  closeLabel: string
  onClose: () => void
}) {
  return (
    <WindowHeader
      icon={icon}
      className="py-0 pr-0"
      title={<h3 className={windowTitleClass}>{title}</h3>}
      close={
        <button
          type="button"
          aria-label={closeLabel}
          onClick={onClose}
          className="grid size-11 place-items-center rounded-xs opacity-70 hover:opacity-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
        >
          <X className="size-4" aria-hidden />
        </button>
      }
    />
  )
}

/** The game menu window the middle button opens: a plain window in the screen's middle, reading
 * straight rather than turned, drawn like the History window, with the table's actions as rows.
 * The two faint notes sit under the list, only when they apply. */
function GameMenuWindow({
  canFullscreen,
  wakeSupported,
  serverNote,
  onAction,
  onClose,
}: {
  canFullscreen: boolean
  wakeSupported: boolean
  serverNote: string | null
  onAction: (action: MenuAction) => void
  onClose: () => void
}) {
  const [sound, setSound] = useState(soundOn)
  const rows: { label: string; icon: LucideIcon; action: MenuAction | 'sound' }[] = [
    { label: 'Pass the turn', icon: SkipForward, action: 'pass' },
    { label: 'High roll', icon: Dice5, action: 'high-roll' },
    { label: 'Dice', icon: Dices, action: 'dice' },
    { label: 'History', icon: History, action: 'history' },
    ...(canFullscreen ? [{ label: 'Fullscreen', icon: Maximize, action: 'fullscreen' as MenuAction }] : []),
    { label: 'Sound effects', icon: sound ? Volume2 : VolumeX, action: 'sound' },
    { label: 'Restart', icon: RotateCcw, action: 'restart' },
    { label: 'End game', icon: Flag, action: 'end' },
    { label: 'Leave', icon: LogOut, action: 'leave' },
  ]
  return (
    <div className="window-in flex max-h-full w-72 max-w-full flex-col overflow-hidden rounded-card border border-line bg-surface shadow-overlay">
      <TableWindowHeader icon={Gamepad2} title="Game" closeLabel="Close the game menu" onClose={onClose} />
      {/* The list scrolls where the window would be taller than the screen, as on a phone held
          sideways, so the X stays in reach. */}
      <div className="flex min-h-0 flex-col gap-0.5 overflow-y-auto p-1.5">
        {rows.map((row) => (
          <button
            key={row.label}
            type="button"
            aria-pressed={row.action === 'sound' ? sound : undefined}
            onClick={() => {
              if (row.action !== 'sound') return onAction(row.action)
              setSoundOn(!sound)
              setSound(!sound)
            }}
            className="flex min-h-11 w-full shrink-0 items-center gap-2 rounded-lg px-3 text-sm text-ink hover:bg-accent/15 focus-visible:outline-2 focus-visible:outline-accent"
          >
            <row.icon
              className={cn('size-4', row.action === 'sound' && !sound ? 'text-ink-faint' : 'text-accent')}
              aria-hidden
            />
            {row.label}
            {row.action === 'sound' ? (
              <span aria-hidden className={cn('ml-auto', sound ? 'text-accent-hi' : 'text-ink-dim')}>
                {sound ? 'On' : 'Off'}
              </span>
            ) : null}
          </button>
        ))}
      </div>
      {!wakeSupported || serverNote !== null ? (
        <div className="flex flex-col gap-1 px-3 pb-2">
          {!wakeSupported ? (
            <p className="text-2xs text-ink-faint">The screen may dim: the browser keeps it awake only over HTTPS.</p>
          ) : null}
          {serverNote !== null ? (
            <p className="text-2xs text-ink-faint">This game is not kept on the server: {serverNote}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** The History window: one block per turn, oldest first and the newest scrolled to, each change a
 * row of its player's colour as a dot, their name, what happened and the signed number apart.
 * The star marks the very last event of the history, the one Undo takes back; the button says
 * what it takes back, the pass or the last change. */
export function HistoryWindow({ game, onUndo, onClose }: { game: Game; onUndo: () => void; onClose: () => void }) {
  const turns = historyTurns(game.history)
  // The star marks the very last event, the one Undo last takes back. A turn is not a line, so
  // when the last event is a turn no line has the star, and the button says the pass.
  const last = game.history.at(-1)
  const current = last !== undefined && last.what !== 'turn' ? last : undefined
  // The seats' colours spread against each other, as on the tiles, so a seat wears one colour.
  const palette = seatPalette(game.seats)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // Scrolled to the newest when it opens.
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [])
  return (
    <div className="window-in flex w-[min(28rem,100%)] max-w-full flex-col overflow-hidden rounded-card border border-line bg-surface shadow-overlay">
      <TableWindowHeader icon={History} title="History" closeLabel="Close the history" onClose={onClose} />
      <div ref={scrollRef} className="max-h-[60svh] overflow-y-auto px-2 py-1.5">
        {game.history.length === 0 ? (
          <p className="text-2xs text-ink-faint">Nothing yet</p>
        ) : (
          turns.map((block, i) => (
            <div key={i}>
              {/* One block per turn, its number small and faint over its rows. */}
              <div className="px-2 pt-1 text-2xs tracking-wide text-ink-faint uppercase">Turn {block.turn}</div>
              {block.events.map((event, j) => {
                const seatIndex = event.seat
                const seat = seatIndex === null ? undefined : game.seats[seatIndex]
                const isCurrent = event === current
                // The signed number sits at the row's end, green for a gain and red for a loss;
                // the out event carries no number.
                const counted =
                  event.what === 'life' ||
                  event.what === 'poison' ||
                  event.what === 'tax' ||
                  event.what === 'counter' ||
                  event.what === 'damage'
                return (
                  <div
                    key={j}
                    // The very last event of the history, the one Undo last takes back, is marked.
                    className={cn('flex min-h-7 items-center gap-2 px-2', isCurrent && 'font-medium')}
                  >
                    {/* The change's number within its turn, from 1. */}
                    <span className="min-w-4 shrink-0 text-right text-2xs text-ink-faint tabular-nums">{j + 1}</span>
                    {isCurrent ? <span aria-hidden className="glint-star size-2 shrink-0" /> : null}
                    {seatIndex !== null && seat !== undefined ? (
                      <>
                        <span
                          aria-hidden
                          className="size-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: palette[seatIndex] ?? colourHex(seat.colour) }}
                        />
                        <span className="min-w-0 truncate text-xs text-ink-dim">{seat.name}</span>
                      </>
                    ) : null}
                    <span className="min-w-0 truncate text-xs text-ink">{eventWords(event, game.seats)}</span>
                    {counted ? (
                      <span
                        className={cn(
                          'ml-auto shrink-0 text-xs tabular-nums',
                          event.delta > 0 ? 'text-good' : 'text-bad',
                        )}
                      >
                        {event.delta > 0 ? `+${event.delta}` : `${event.delta}`}
                      </span>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ))
        )}
      </div>
      <div className="border-t border-line p-1">
        <button
          type="button"
          onClick={onUndo}
          disabled={game.history.length === 0}
          className="w-full rounded px-3 py-2 text-left text-sm text-ink hover:bg-accent/25 focus-visible:outline-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
        >
          {last?.what === 'turn' ? 'Undo pass turn' : 'Undo last'}
        </button>
      </div>
    </div>
  )
}
