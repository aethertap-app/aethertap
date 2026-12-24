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
  X,
  type LucideIcon,
} from 'lucide-react'
import { Navigate, useParams } from 'react-router'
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
import { TableSeats } from '@/components/table-seats'
import { WindowHeader } from '@/components/ui/window-header'
import { inApp, tap } from '@/lib/app'
import { api, errorText, useMe } from '@/lib/api'
import {
  advanceTurn,
  clearGame,
  finishedGame,
  loadGame,
  pauseTurn,
  pushUnsent,
  readGame,
  resumeTurn,
  rollDie,
  rollHigh,
  saveGame,
  startGame,
  tableLayout,
  undoLast,
  waitsForRetry,
  winnerSeat,
  type Game,
} from '@/lib/game'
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
import { LiveSender, deviceCopy, useLiveGames } from '@/lib/live-games'
import { holdDark } from '@/lib/look'
import { colourHex, seatPalette } from '@/lib/players'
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
  const username = me.data?.username ?? ''
  // The game stored for this user, read once as the page opens.
  const [stored] = useState<Game | null>(() => {
    const u = me.data?.username
    return u ? loadGame(u) : null
  })
  // The game shown at this address: the device's working copy when it is this game, and filled
  // from the server below when it is not.
  const [game, setGame] = useState<Game | null>(() => (stored !== null && stored.id === id ? stored : null))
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
  // Set when a send answers 410: the game was closed on another device, the working copy is
  // dropped, and the table says so.
  const [closedElsewhere, setClosedElsewhere] = useState(false)
  // The live summaries, so the device's copy and the server's can be told apart by which changed
  // last.
  const live = useLiveGames()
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

  // The copy shown at this address: the device's working game when it is this game and the server
  // holds nothing newer, else the server's, fetched from the address and kept as the working game.
  // A reload never waits on the server while the device holds this game.
  useEffect(() => {
    if (id === undefined || username === '') return
    const summary = (live.data ?? []).find((g) => g.device_id === id) ?? null
    const mine = deviceCopy(stored, id, summary)
    if (mine !== null) {
      if (gameRef.current === null) {
        gameRef.current = mine
        setGame(mine)
      }
      // The server's first answer decides once. Later ones carry this table's own sends, which look
      // newer than the copy it opened with, and taking them would undo the last taps.
      if (live.data !== undefined) fetched.current = id
      return
    }
    if (fetched.current === id) return
    fetched.current = id
    // What is on screen when the fetch starts, or null while nothing is. A game that moved on
    // while the fetch ran is newer than anything it brings, and stays the one shown; the fetch is
    // not cancelled when the effect runs again, or a late answer to the list would leave the page
    // on its loading mark for good.
    const shown = gameRef.current
    void (async () => {
      try {
        const full = readGame(await api<unknown>(`/api/games/live/${id}`))
        if (full === null) {
          if (gameRef.current === null) setMissing(true)
          return
        }
        if (gameRef.current !== shown) return
        saveGame(username, full)
        gameRef.current = full
        setGame(full)
      } catch {
        // No answer: the line for a game that is gone shows when nothing else is on screen.
        if (gameRef.current === null) setMissing(true)
      }
    })()
  }, [id, username, stored, live.data])

  // The game is kept on the server from the moment it opens: a sender made once, sent on opening
  // and after every change, and dropped when the table closes. A 410 answers it: the game was
  // closed on another device, the working copy goes, and the table says so.
  useEffect(() => {
    const current = gameRef.current
    if (!current || senderRef.current) return
    const sender = new LiveSender(current.id, (status, message) => {
      if (status === 410) {
        clearGame(username)
        endedRef.current = true
        setClosedElsewhere(true)
      } else {
        setServerNote(message)
      }
    })
    senderRef.current = sender
    sender.push(current)
    return () => {
      sender.dispose()
      senderRef.current = null
    }
  }, [game?.id, username])

  // Every timer the table started goes when it closes, and the turn clock stops with the table:
  // the time each seat has spent on its turns is kept with the game. A game just ended and kept
  // is not stored again here.
  useEffect(
    () => () => {
      presses.stopAll()
      for (const t of diceTimers.current.values()) clearTimeout(t)
      if (rollTimer.current !== null) clearTimeout(rollTimer.current)
      const current = gameRef.current
      if (current !== null && !endedRef.current) {
        const next = pauseTurn(current)
        if (next !== current) saveGame(username, next)
      }
    },
    [presses, username],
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
  // opening has not been started, so nobody loses time while seats are claimed.
  useEffect(() => {
    const current = gameRef.current
    if (current === null || !current.playing) return
    const next = resumeTurn(current)
    if (next === current) return
    gameRef.current = next
    setGame(next)
    saveGame(username, next)
    senderRef.current?.push(next)
  }, [game?.id, username])

  // The turn clock stops while the page is hidden and starts again when it shows.
  useEffect(() => {
    const onVis = () => {
      const current = gameRef.current
      if (current === null) return
      const next = document.visibilityState === 'visible' && current.playing ? resumeTurn(current) : pauseTurn(current)
      if (next === current) return
      gameRef.current = next
      setGame(next)
      saveGame(username, next)
      senderRef.current?.push(next)
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [username])

  // Escape closes the tiles' panels and the open window. A window above has taken the event when
  // it is prevented, so this leaves it to that one.
  useEffect(() => {
    if (Object.keys(openPanels).length === 0 && panel === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      setOpenPanels({})
      setPanel(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openPanels, panel])

  /** One press on a tile: the life by `delta`, stored on the device at once. While the opening waits
   * for the play button it does nothing. */
  const tileTap = useCallback(
    (seat: number, delta: number) => {
      const current = gameRef.current
      if (!current || !current.playing) return
      // A seat changed: the winner window may come back.
      setWinnerHidden(false)
      const next = tapLife(username, current, seat, delta)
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
    [username, noteLife],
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
    if (!current || current.playing) return
    const next = startGame(current)
    gameRef.current = next
    setGame(next)
    saveGame(username, next)
    senderRef.current?.push(next)
  }, [username])

  const passTurn = useCallback(() => {
    const current = gameRef.current
    if (!current) return
    const next = advanceTurn(current)
    gameRef.current = next
    setGame(next)
    saveGame(username, next)
    senderRef.current?.push(next)
  }, [username])

  /** One change from a tile's foot or windows, or the History window: the new game is kept on the
   * device at once. A change that applied nothing leaves the game as it is. */
  const applyCounter = useCallback(
    (change: (game: Game) => Game) => {
      const current = gameRef.current
      if (!current) return
      const next = change(current)
      if (next === current) return
      // A seat changed: the winner window may come back.
      setWinnerHidden(false)
      noteLife(current, next)
      gameRef.current = next
      setGame(next)
      saveGame(username, next)
      senderRef.current?.push(next)
    },
    [username, noteLife],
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
    if (!current) return
    const next = restartGame(username, current)
    gameRef.current = next
    setGame(next)
    // Restart keeps the live game: the restarted state is sent to the same device id.
    senderRef.current?.push(next)
    setRestarting(false)
    setPanel(null)
    setOpenPanels({})
    setRolls(null)
    clearLifeStarts()
  }, [username, clearLifeStarts])
  const leave = useLeaveTable()
  /** Ends the game by sending it to the server to be kept. A send that gets no answer waits on the
   * device and is sent later, and the owner lands on Games; a refusal keeps the game and
   * the window says why it could not be saved. */
  const saveFinished = useCallback(
    async (winner: number | null) => {
      const current = gameRef.current
      if (!current || !username) return
      // Ending the game stops keeping it live: the save below drops the live game on the server,
      // and the sender must not send the state again after it, unless the save is refused.
      senderRef.current?.pause()
      const finished = finishedGame(current, winner)
      setSaveError(null)
      try {
        await api('/api/games', { method: 'POST', body: finished })
      } catch (error) {
        if (!waitsForRetry(error)) {
          // A refusal: the game stays on the device, and the window says why.
          setSaveError(errorText(error))
          senderRef.current?.resume()
          return
        }
        // No answer: the finished game waits on the device and is sent later.
        pushUnsent(username, finished)
      }
      // The game is kept; closing the table must not store it again with the clock stopped.
      endedRef.current = true
      clearGame(username)
      setPanel(null)
      leave()
    },
    [username, leave],
  )

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void document.documentElement.requestFullscreen()
  }

  if (id === undefined) {
    // /games/table with no address: the device's working game's address, or Games.
    return <Navigate to={stored !== null ? `/games/table/${stored.id}` : '/games'} replace />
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
  const closeOutside = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) setPanel(null)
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
            <EndGameWindow game={game} error={saveError} onSave={saveFinished} onClose={() => setPanel(null)} />
          )}
        </div>
      ) : null}
      {winner !== null && !winnerHidden ? (
        // One seat is left: the table says who won, in a window that reads straight rather than
        // turned like the tiles, and offers to keep the game or carry on at the table.
        <div className="backdrop-in absolute inset-0 z-40 flex items-center justify-center bg-surface/70 p-4">
          <div className="window-in flex flex-col items-center gap-4 rounded-card border border-line bg-raised p-5 shadow-overlay">
            <span className="text-center text-lg font-medium text-ink">{game.seats[winner]?.name} wins</span>
            {saveError ? <p className="text-center text-xs text-bad">{saveError}</p> : null}
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => saveFinished(winner)}>Save game</Button>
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
  const rows: { label: string; icon: LucideIcon; action: MenuAction }[] = [
    { label: 'Pass the turn', icon: SkipForward, action: 'pass' },
    { label: 'High roll', icon: Dice5, action: 'high-roll' },
    { label: 'Dice', icon: Dices, action: 'dice' },
    { label: 'History', icon: History, action: 'history' },
    ...(canFullscreen ? [{ label: 'Fullscreen', icon: Maximize, action: 'fullscreen' as MenuAction }] : []),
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
            onClick={() => onAction(row.action)}
            className="flex min-h-11 w-full shrink-0 items-center gap-2 rounded-lg px-3 text-sm text-ink hover:bg-accent/15 focus-visible:outline-2 focus-visible:outline-accent"
          >
            <row.icon className="size-4 text-accent" aria-hidden />
            {row.label}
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
 * Undo last stays. The step it takes back keeps its mark. */
function HistoryWindow({ game, onUndo, onClose }: { game: Game; onUndo: () => void; onClose: () => void }) {
  const turns = historyTurns(game.history)
  // The step the game is on, the one Undo last takes back, is the last change that is not a turn.
  const current = game.history.findLast((event) => event.what !== 'turn')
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
                    // The step the game is on, the one Undo last takes back, is marked.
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
          Undo last
        </button>
      </div>
    </div>
  )
}

/** The End game window: pick the winner from the seats, or a draw, then save the game. */
function EndGameWindow({
  game,
  error,
  onSave,
  onClose,
}: {
  game: Game
  error: string | null
  onSave: (winner: number | null) => void
  onClose: () => void
}) {
  // The chosen outcome: a seat's number, a draw, or nothing picked yet.
  const [picked, setPicked] = useState<number | 'draw' | null>(null)
  const choice = 'w-full rounded px-3 py-1.5 text-left text-sm focus-visible:outline-2 focus-visible:outline-accent'
  const on = 'bg-accent/25 text-ink'
  const off = 'text-ink-dim hover:bg-accent/25 hover:text-ink'
  return (
    <div className="window-in flex max-h-full w-72 flex-col overflow-hidden rounded-card border border-line bg-surface shadow-overlay">
      <TableWindowHeader icon={Flag} title="End game" closeLabel="Close the end of the game" onClose={onClose} />
      <div className="max-h-60 min-h-0 space-y-0.5 overflow-y-auto p-1.5">
        {game.seats.map((seat, i) => (
          <button
            key={i}
            type="button"
            aria-pressed={picked === i}
            aria-label={`${seat.name} wins`}
            onClick={() => setPicked(i)}
            className={cn(choice, picked === i ? on : off)}
          >
            {seat.name} wins
          </button>
        ))}
        <button
          type="button"
          aria-pressed={picked === 'draw'}
          onClick={() => setPicked('draw')}
          className={cn(choice, picked === 'draw' ? on : off)}
        >
          Draw
        </button>
      </div>
      <div className="border-t border-line p-1">
        {error ? <p className="px-3 pt-1 pb-0.5 text-2xs text-bad">{error}</p> : null}
        <button
          type="button"
          disabled={picked === null}
          onClick={() => onSave(picked === 'draw' ? null : picked)}
          className="w-full rounded px-3 py-1.5 text-left text-sm text-ink hover:bg-accent/25 focus-visible:outline-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-50"
        >
          Save game
        </button>
      </div>
    </div>
  )
}
