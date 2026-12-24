/** Helpers for the table: the long press, the turned drag scroll, the clock text, the hole's
 * place in a tile, the dice, the history rows, the two writes the table makes to the stored game,
 * and the screen wake lock. Pure where it can be, so the tests can drive them. The high roll
 * (`rollDie`, `highRollWinners`, `rollHigh`) lives in `@/lib/game`, beside the game that rolls
 * it. */

import { useEffect, useRef, useState } from 'react'

import { inApp, native } from '@/lib/app'
import {
  COUNTER_LABELS,
  MANA_LABELS,
  addCounter,
  changeCounter,
  changeDamage,
  changeLife,
  changeMana,
  changePoison,
  changeTax,
  counterWord,
  removeCounter,
  saveGame,
  setPool,
  setWatch,
  zeroMana,
  type CounterKind,
  type Game,
  type GameEvent,
  type GameFormat,
  type ManaColor,
  type Seat,
} from '@/lib/game'

/** One coin flip, from an injected random function (Math.random by default). */
export function coinFlip(rand: () => number = Math.random): 'heads' | 'tails' {
  return rand() < 0.5 ? 'heads' : 'tails'
}

/** The game's length as text: "12:05", and past one hour "1:02:03". Never negative. */
export function clockText(startedAt: number, now: number): string {
  const total = Math.max(0, Math.floor((now - startedAt) / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(seconds).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}

/** How long a press must be held before it changes life by ten at once. */
export const LONG_PRESS_MS = 500

/** While a hold goes on past the long-press time, the gap between two more presses of ten. */
export const LONG_PRESS_REPEAT_MS = 500

/** One press per pointer, so taps and holds on two tiles go on at the same time. A short tap gives
 * one, a hold past the long-press time gives ten, and every repeat time while it is held; a
 * `repeatMs` of null gives the hold once, however long it is held. The tests drive it with fake
 * timers. */
export interface LongPressTracker {
  /** Gives `pointerId` a press, replacing any it already had. `onTap` fires when the press ends
   * before the long-press time; `onLong` fires at the long-press time and again every repeat
   * time while the press is still held, once only when `repeatMs` was null. */
  start(pointerId: number, onTap: () => void, onLong: () => void): void
  /** Ends the press `pointerId` had: a short tap, if the long press had not fired already. */
  end(pointerId: number): void
  /** Gives up the press `pointerId` had without a tap, when the pointer slid off or was
   * cancelled. */
  cancel(pointerId: number): void
  /** Gives up every press, when the table closes. */
  stopAll(): void
}

export function longPressTracker(
  delayMs: number = LONG_PRESS_MS,
  repeatMs: number | null = LONG_PRESS_REPEAT_MS,
): LongPressTracker {
  const presses = new Map<
    number,
    {
      timeout: ReturnType<typeof setTimeout> | null
      interval: ReturnType<typeof setInterval> | null
      long: boolean
      tap: () => void
    }
  >()
  const drop = (pointerId: number) => {
    const press = presses.get(pointerId)
    if (press === undefined) return
    presses.delete(pointerId)
    if (press.timeout !== null) clearTimeout(press.timeout)
    if (press.interval !== null) clearInterval(press.interval)
  }
  return {
    start(pointerId, onTap, onLong) {
      drop(pointerId)
      const press = {
        timeout: null as ReturnType<typeof setTimeout> | null,
        interval: null as ReturnType<typeof setInterval> | null,
        long: false,
        tap: onTap,
      }
      press.timeout = setTimeout(() => {
        const current = presses.get(pointerId)
        if (current === undefined) return
        current.long = true
        onLong()
        // A repeat of null fires the hold once; else the hold still goes on: another ten every
        // repeat time until end, cancel or stopAll.
        if (repeatMs !== null) current.interval = setInterval(onLong, repeatMs)
      }, delayMs)
      presses.set(pointerId, press)
    },
    end(pointerId) {
      const press = presses.get(pointerId)
      if (press === undefined) return
      presses.delete(pointerId)
      if (press.timeout !== null) clearTimeout(press.timeout)
      if (press.interval !== null) clearInterval(press.interval)
      if (!press.long) press.tap()
    },
    cancel(pointerId) {
      drop(pointerId)
    },
    stopAll() {
      for (const pointerId of [...presses.keys()]) drop(pointerId)
    },
  }
}

/** Whether a click came from a key or a screen reader, with no pointer behind it. The click count
 * alone does not tell: Chrome on Android gives some finger taps a count of 0 too, and those have
 * already counted as a press. */
export function keyClick(click: { detail: number; pointerType?: string }): boolean {
  return click.detail === 0 && !click.pointerType
}

/** How far a pointer must travel before a drag scrolls, in px, so a tap still taps. */
export const DRAG_SLOP_PX = 6

/** A movement of the screen in the own axes of a box turned `rotate` degrees: a box turned 90
 * reads the screen's x as its y, 180 flips both, 270 the minus of the screen's x as its y. */
export function turnedMovement(dx: number, dy: number, rotate: 0 | 90 | 180 | 270): { dx: number; dy: number } {
  if (rotate === 90) return { dx: dy, dy: -dx }
  if (rotate === 180) return { dx: -dx, dy: -dy }
  if (rotate === 270) return { dx: -dy, dy: dx }
  return { dx, dy }
}

/** Drag to scroll for a scrolling box inside a turned tile: Chrome on Android will not touch or
 * wheel scroll a box inside a rotated parent, whatever its touch-action says, so a turned box
 * follows the finger itself, on touch and pen, in its own turned axes past a small slop, and fires
 * no tap after a drag. Nothing is attached while the box stands straight, where native scrolling
 * works. */
export function useDragScroll(rotate: 0 | 90 | 180 | 270) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || rotate === 0) return
    let pointerId: number | null = null
    let startX = 0
    let startY = 0
    let startScroll = 0
    let dragged = false
    // The click a drag would end with, swallowed so a drag never taps.
    let swallowClick = false
    const onDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' || pointerId !== null) return
      pointerId = e.pointerId
      startX = e.clientX
      startY = e.clientY
      startScroll = el.scrollTop
      dragged = false
      swallowClick = false
    }
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return
      const dx = e.clientX - startX
      const dy = e.clientY - startY
      if (!dragged) {
        if (Math.hypot(dx, dy) < DRAG_SLOP_PX) return
        dragged = true
      }
      // The content follows the finger in the box's own axes: dragging up in them scrolls down.
      el.scrollTop = startScroll - turnedMovement(dx, dy, rotate).dy
    }
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return
      pointerId = null
      if (dragged) {
        dragged = false
        swallowClick = true
      }
    }
    const onClick = (e: MouseEvent) => {
      if (!swallowClick) return
      swallowClick = false
      e.preventDefault()
      e.stopPropagation()
    }
    // The wheel turns the same way, for a mouse on a turned tile.
    const onWheel = (e: WheelEvent) => {
      const step = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1
      el.scrollTop += turnedMovement(e.deltaX * step, e.deltaY * step, rotate).dy
    }
    el.addEventListener('pointerdown', onDown)
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerup', onUp)
    el.addEventListener('pointercancel', onUp)
    el.addEventListener('click', onClick, true)
    el.addEventListener('wheel', onWheel)
    return () => {
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerup', onUp)
      el.removeEventListener('pointercancel', onUp)
      el.removeEventListener('click', onClick, true)
      el.removeEventListener('wheel', onWheel)
    }
  }, [rotate])
  return ref
}

/** A rectangle in px: its top left corner and its size. */
export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** Where the hole's centre sits in one tile, measured from the tile's own top left corner in the
 * tile's turned axes: the tile's cell rectangle in screen space, the screen's middle (the hole's
 * centre) and the tile's turn. The tile's own width and height come back with it, swapped when the
 * tile reads 90 or 270, so the mask and the tile's plan read the same coordinates. A tile the hole does not touch gets a centre outside it. */
export function holeInTile(
  cell: { left: number; top: number; width: number; height: number },
  centre: { x: number; y: number },
  rotate: 0 | 90 | 180 | 270,
): { x: number; y: number; w: number; h: number } {
  // The tile's own size: a tile turned 90 or 270 reads its width along the screen's other side.
  const swap = rotate === 90 || rotate === 270
  const w = swap ? cell.height : cell.width
  const h = swap ? cell.width : cell.height
  // The hole's centre from the tile's centre, in screen coordinates, turned back into the tile's
  // own axes, then read from the tile's top left corner.
  const dx = centre.x - (cell.left + cell.width / 2)
  const dy = centre.y - (cell.top + cell.height / 2)
  const cos = rotate === 180 ? -1 : rotate === 0 ? 1 : 0
  const sin = rotate === 90 ? 1 : rotate === 270 ? -1 : 0
  const hx = dx * cos + dy * sin
  const hy = -dx * sin + dy * cos
  return { x: w / 2 + hx, y: h / 2 + hy, w, h }
}

/** The radii of a tile's corners in its own turned axes, top left then clockwise: a corner that sits in a
 * corner of the screen follows the screen's own curve (`screen`, top left then clockwise, in px), less the
 * gap around the tiles, so it never runs under it; any other corner is null and keeps the card radius. */
export function tileCorners(
  cell: { left: number; top: number; width: number; height: number },
  size: { w: number; h: number },
  rotate: 0 | 90 | 180 | 270,
  screen: readonly number[],
): (number | null)[] {
  const near = GRID_PAD + 2
  const left = cell.left < near
  const top = cell.top < near
  const right = cell.left + cell.width > size.w - near
  const bottom = cell.top + cell.height > size.h - near
  const atScreen = [top && left, top && right, bottom && right, bottom && left]
  const onScreen = atScreen.map((at, i) => {
    const curve = (screen[i] ?? 0) - GRID_PAD
    return at && curve > 0 ? curve : null
  })
  // A tile turned clockwise puts its own corner i on the screen's corner i + quarter turns.
  const quarters = rotate / 90
  return [0, 1, 2, 3].map((i) => onScreen[(i + quarters) % 4] ?? null)
}

/** What a tile's badge is about: a counter the seat carries (poison, tax, or another kind), the
 * mana pool's one colour, or the commander damage received from one commander. Each pool badge
 * carries its own colour, and each damage badge the dealing seat and its commander. */
export type TileSel =
  | { kind: 'counter'; counter: CounterKind; commander?: number }
  | { kind: 'damage'; from: number; commander: number }
  | { kind: 'pool'; color: ManaColor }

/** A selection as one word: a React key, and what an opened counter is remembered by. */
export function selKey(sel: TileSel): string {
  if (sel.kind === 'damage') return `damage-${sel.from}-${sel.commander}`
  if (sel.kind === 'pool') return `pool-${sel.color}`
  return `counter-${sel.counter}-${sel.commander ?? 0}`
}

/** The value a selection shows: poison, tax and the carried counters from the seat's own fields and
 * list, the pool as its one named colour's value, and damage as the named commander's dealt. */
export function selValue(seat: Seat, sel: TileSel): number {
  if (sel.kind === 'pool') return seat.mana[sel.color]
  if (sel.kind === 'damage') return seat.damage[sel.from]?.[sel.commander] ?? 0
  if (sel.counter === 'poison') return seat.poison
  if (sel.counter === 'tax') return seat.tax[sel.commander ?? 0] ?? 0
  return seat.counters.find((c) => c.kind === sel.counter)?.value ?? 0
}

/** The name a selection shows: tax naming its commander, or "Commander tax" at a seat that leads
 * with none, the custom counter its own name, damage the dealing commander's name (or the dealing
 * seat's own name when it leads with none), and the pool the colour's word with "mana", as
 * "Green mana". */
export function selName(seat: Seat, seats: readonly Seat[], sel: TileSel): string {
  if (sel.kind === 'pool') return `${MANA_LABELS[sel.color]} mana`
  if (sel.kind === 'damage') {
    const from = seats[sel.from]
    return from?.commanders[sel.commander] ?? from?.name ?? 'a commander'
  }
  if (sel.counter === 'tax') {
    const cmd = seat.commanders[sel.commander ?? 0]
    return cmd === undefined ? COUNTER_LABELS.tax : `Tax: ${cmd}`
  }
  if (sel.counter === 'custom') return seat.counters.find((c) => c.kind === 'custom')?.name || COUNTER_LABELS.custom
  return COUNTER_LABELS[sel.counter]
}

/** What a damage disc says: whose commander dealt it, as the table knows its players. A player with
 * two commanders has each named, "Sauron" for "Sauron, the Dark Lord". */
export function damageName(seats: readonly Seat[], from: number, commander: number): string {
  const seat = seats[from]
  if (!seat) return 'A commander'
  if (seat.commanders.length > 1) return shortName(seat.commanders[commander] ?? seat.name)
  return `${seat.name}\u2019s commander`
}

/** A card's name up to its comma. */
export function shortName(name: string): string {
  return name.split(',')[0] ?? name
}

/** Puts a counter on a seat at 1, as the counter window's Add does. A tax with two commanders starts
 * at 0, since only the player knows which of them died, and damage starts at 0, since it costs life. */
export function addAtOne(game: Game, seat: number, sel: TileSel, name = ''): Game {
  if (sel.kind === 'pool') return changeMana(setPool(game, seat, sel.color, true), seat, sel.color, 1)
  if (sel.kind === 'damage') return setWatch(game, seat, sel.from, sel.commander, true)
  const added = addCounter(game, seat, sel.counter, name)
  if (added === game) return game
  if (sel.counter === 'tax' && (game.seats[seat]?.commanders.length ?? 0) > 1) return added
  return stepSel(added, seat, sel, 1)
}

/** Takes a counter off a seat, whatever it holds. */
export function takeOff(game: Game, seat: number, sel: TileSel): Game {
  if (sel.kind === 'pool') return setPool(game, seat, sel.color, false)
  if (sel.kind === 'damage') return setWatch(game, seat, sel.from, sel.commander, false)
  return removeCounter(game, seat, sel.counter)
}

/** The life each seat's running change started from, after a change to the game: a seat whose life
 * just moved keeps the start it had, or starts from the life before. */
export function changeStarts(
  starts: Readonly<Record<number, number>>,
  before: Game,
  after: Game,
): { starts: Record<number, number>; moved: number[] } {
  const moved = after.seats.flatMap((s, i) => (s.life !== before.seats[i]?.life ? [i] : []))
  const next = { ...starts }
  for (const i of moved) next[i] ??= before.seats[i]?.life ?? 0
  return { starts: next, moved }
}

/** Why a seat is out, as its tile says it: nothing for life, which Dead says alone. */
export function outReason(seat: Seat, seats: readonly Seat[]): string {
  if (seat.out_by === 'poison') return 'Ten poison'
  if (seat.out_by === 'forfeit') return 'Forfeit'
  if (seat.out_by !== 'damage') return ''
  let most = { from: -1, value: 0 }
  seat.damage.forEach((row, from) => {
    for (const value of row) if (value > most.value) most = { from, value }
  })
  return `${most.value} from ${seats[most.from]?.name ?? 'a commander'}`
}

/** One step on a selection, from an opened counter or the counter window: it changes by one, poison
 * and tax going through the seat's own fields, damage through the dealing seat's commander, a pool
 * colour through the pool, and the rest through the counter it carries. */
export function stepSel(game: Game, seat: number, sel: TileSel, delta: number): Game {
  if (sel.kind === 'pool') return changeMana(game, seat, sel.color, delta)
  if (sel.kind === 'damage') return changeDamage(game, seat, sel.from, sel.commander, delta)
  if (sel.counter === 'poison') return changePoison(game, seat, delta)
  if (sel.counter === 'tax') return changeTax(game, seat, sel.commander ?? 0, delta)
  return changeCounter(game, seat, sel.counter, delta)
}

/** The counters a tile shows, in order: the commander damage, one disc per commander of each other
 * seat (a seat with none counts as one, its damage on commander 0), then the mana colours switched on,
 * then the counters the seat carries (tax one per commander), all of them at zero too. In a commander
 * game every disc shows from the start; in any other, only one turned on or dealt. */
export function seatBadges(seats: readonly Seat[], index: number, format: GameFormat): TileSel[] {
  const badges: TileSel[] = []
  const seat = seats[index]
  if (!seat) return badges
  for (const sel of damageSels(seats, index)) {
    if (format === 'commander' || seat.watch.includes(`${sel.from}-${sel.commander}`) || selValue(seat, sel) > 0) {
      badges.push(sel)
    }
  }
  for (const color of seat.pool) badges.push({ kind: 'pool', color })
  let taxSeen = 0
  for (const c of seat.counters) {
    if (c.kind === 'tax') {
      badges.push({ kind: 'counter', counter: 'tax', commander: taxSeen })
      taxSeen++
    } else {
      badges.push({ kind: 'counter', counter: c.kind })
    }
  }
  return badges
}

/** Every commander that can deal a seat damage, in seat order. */
export function damageSels(seats: readonly Seat[], index: number): Extract<TileSel, { kind: 'damage' }>[] {
  return seats.flatMap((other, from) =>
    from === index
      ? []
      : Array.from({ length: Math.max(1, other.commanders.length) }, (_, commander) => ({
          kind: 'damage' as const,
          from,
          commander,
        })),
  )
}

/** The table grid's padding and gap, in px: `p-1.5` and `gap-1.5`. */
export const GRID_PAD = 6
export const GRID_GAP = 6

/** One grid track's size and the run of tracks a cell spans: the CSS grid gives each column and row
 * a share of the space left after the gaps. */
function trackSizes(count: number, fr: number[] | null, inner: number, gap: number): number[] {
  const avail = inner - gap * (count - 1)
  if (fr === null) return Array.from({ length: count }, () => avail / count)
  const sum = fr.reduce((a, b) => a + b, 0)
  return fr.map((f) => (avail * f) / sum)
}

/** A cell's position and size along one axis: the tracks before `start`, then the tracks it spans. */
function trackRun(tracks: number[], gap: number, start: number, end: number): { pos: number; size: number } {
  let pos = 0
  for (let i = 0; i < start; i++) pos += (tracks[i] ?? 0) + gap
  let size = 0
  for (let i = start; i < end; i++) size += (tracks[i] ?? 0) + (i > start ? gap : 0)
  return { pos, size }
}

/** A grid area's four numbers: row start, column start, row end, column end, the ends exclusive. */
function parseArea(area: string): [number, number, number, number] {
  const [rs, cs, re, ce] = area.split(' / ').map(Number)
  return [rs ?? 1, cs ?? 1, re ?? 1, ce ?? 1]
}

/** Every seat's cell rectangle in screen space, and the rotation its tile turns, for a layout on a
 * screen of this size: transposed when the screen is wider than tall, as the table draws it. The
 * tile's own size is the cell's, swapped when the rotation is 90 or 270. */
export function tableCells(
  screenW: number,
  screenH: number,
  layout: { cols: number; rows: number; rowFr: number[]; seats: { area: string; rotate: 0 | 90 | 180 | 270 }[] },
): { x: number; y: number; w: number; h: number; rotate: 0 | 90 | 180 | 270 }[] {
  const landscape = screenW > screenH
  // The drawn layout: transposed for a wide screen, which swaps columns and rows and turns every
  // tile 90 degrees more.
  const drawn = landscape
    ? {
        cols: layout.rows,
        rows: layout.cols,
        seats: layout.seats.map((s) => {
          const [rs, cs, re, ce] = parseArea(s.area)
          return {
            area: `${cs} / ${layout.rows - re + 2} / ${ce} / ${layout.rows - rs + 2}`,
            rotate: ((s.rotate + 90) % 360) as 0 | 90 | 180 | 270,
          }
        }),
      }
    : layout
  // A wide screen sizes its columns by the reversed row shares and its rows equally; a tall one the
  // other way round.
  const colTracks = trackSizes(
    drawn.cols,
    landscape ? [...layout.rowFr].reverse() : null,
    screenW - 2 * GRID_PAD,
    GRID_GAP,
  )
  const rowTracks = trackSizes(drawn.rows, landscape ? null : layout.rowFr, screenH - 2 * GRID_PAD, GRID_GAP)
  return drawn.seats.map((s) => {
    const [rs, cs, re, ce] = parseArea(s.area)
    const col = trackRun(colTracks, GRID_GAP, cs - 1, ce - 1)
    const row = trackRun(rowTracks, GRID_GAP, rs - 1, re - 1)
    return { x: GRID_PAD + col.pos, y: GRID_PAD + row.pos, w: col.size, h: row.size, rotate: s.rotate }
  })
}

/** One tap on a panel: the seat's life by `delta`, stored on the device at once. The game given
 * is never touched; the new one is returned. */
export function tapLife(username: string, game: Game, seat: number, delta: number): Game {
  const next = changeLife(game, seat, delta)
  saveGame(username, next)
  return next
}

/** Restart: every life back to the game's starting life, every counter and every mana colour off
 * the tile, the turn time to 0 and the history empty, and the turn back to 1, stored at once. */
export function restartGame(username: string, game: Game): Game {
  const next: Game = {
    ...game,
    turn: 1,
    history: [],
    seats: game.seats.map((s) => ({
      ...s,
      life: game.starting_life,
      poison: 0,
      tax: s.commanders.map(() => 0),
      out: false,
      out_by: null,
      mana: zeroMana(),
      pool: [],
      watch: [],
      damage: [],
      counters: [],
      time_ms: 0,
    })),
  }
  saveGame(username, next)
  return next
}

/** The history as the History window's turn blocks, oldest first: one block per turn, its number
 * as drawn and the changes of that turn. Turn events are not events of a block; they end it, and
 * the changes before the first turn event belong to Turn 1, the number they carry. */
export function historyTurns(history: readonly GameEvent[]): { turn: number; events: GameEvent[] }[] {
  const turns: { turn: number; events: GameEvent[] }[] = []
  for (const event of history) {
    if (event.what === 'turn') {
      // The turn event opens the block of the turn it names; two turns with the same number,
      // a pass that did not step the turn, stay one block.
      const last = turns[turns.length - 1]
      if (last === undefined || event.turn > last.turn) turns.push({ turn: Math.max(event.turn, 1), events: [] })
      continue
    }
    const last = turns[turns.length - 1]
    if (last === undefined || event.turn > last.turn) turns.push({ turn: Math.max(event.turn, 1), events: [] })
    turns[turns.length - 1]!.events.push(event)
  }
  return turns
}

/** One history event as its words alone, the number sitting apart at the row's end: "Life",
 * "Poison", "Commander tax", the counter's word, "Commander damage from Kozilek", "Out",
 * "Back in". The player's name is the row's, the numbers are not here. */
export function eventWords(event: GameEvent, seats: readonly Pick<Seat, 'name' | 'commanders'>[]): string {
  if (event.what === 'turn') return `Turn ${event.turn}`
  if (event.what === 'life') return 'Life'
  if (event.what === 'poison') return 'Poison'
  if (event.what === 'tax') return 'Commander tax'
  if (event.what === 'counter' && event.counter !== undefined) {
    return counterWord(event.counter, event.name)
  }
  if (event.what === 'out') return event.delta > 0 ? 'Out' : 'Back in'
  const commander =
    event.from !== undefined && event.commander !== undefined
      ? (seats[event.from]?.commanders[event.commander] ?? 'a commander')
      : 'a commander'
  return `Commander damage from ${commander}`
}

/** Whether a number reads the same upside down as another: 6 and 9 do, so on a turned tile, and
 * on the dice, they are underlined, as the usual dice convention has it. */
export function needsUnderline(value: number): boolean {
  return value === 6 || value === 9
}

/** A tile below ten life, and not out, shows the calm red warning. */
export function isLowLife(seat: Pick<Seat, 'life' | 'out'>): boolean {
  return seat.life < 10 && !seat.out
}

/** How leaving the table leaves the entry it stands on: step back over it, or take its place. */
type LeaveWay = 'back' | 'replace'

/** The decision on its own, so it can be tested: step back over the entry when its state carries
 * the Games mark, left there by the New game link or Resume on the Games page, so Back from the
 * page before never meets the table or New game again; and replace the entry with Games in place
 * when it does not, as with a table opened directly, from Home, or after a reload. */
export function leaveWay(state: unknown): LeaveWay {
  const marked = state as { fromGames?: boolean } | null | undefined
  return marked?.fromGames === true ? 'back' : 'replace'
}

/*
 * Motion. Every entry animation is ease-out, every leaving animation ease-in, all 150 to 250 ms,
 * transform and opacity only, and all of it off under prefers-reduced-motion (the one media block
 * in index.css). The durations live here so the page and the tests read the same numbers.
 */

/** The shortest gap between two life ticks while a hold repeats, in ms, so the pop never stutters. */
export const TICK_MIN_GAP_MS = 120
/** The running change fades in, and rises 6 px as it fades out when it settles. */
export const CHANGE_EXIT_MS = 180
/** A tile's panel fades in over 150 ms and back out over 120 ms, then unmounts. */
export const PANEL_EXIT_MS = 120
/** The opening's rolls count up to their real value in about this long, the first time only. */
export const OPENING_COUNT_MS = 600

/** Which way a life tick moves: a gain ticks up, a loss down, and no change gives no tick. */
export function tickDirection(prev: number, next: number): 'up' | 'down' | null {
  if (next > prev) return 'up'
  if (next < prev) return 'down'
  return null
}

/** Whether a life tick may play now: at most one every `minGapMs`, so a hold repeating does not
 * stutter the pop. `lastTickAt` is 0 before the first tick, which always plays. */
export function canTick(now: number, lastTickAt: number, minGapMs: number = TICK_MIN_GAP_MS): boolean {
  return lastTickAt <= 0 || now - lastTickAt >= minGapMs
}

/** Whether a life change from `prev` to `next` at `now` plays a tick, given the last one played at
 * `lastTickAt`: a change plays a tick only when it changed something and the hold throttle allows
 * it. */
export function shouldTickLife(prev: number, next: number, now: number, lastTickAt: number): boolean {
  return tickDirection(prev, next) !== null && canTick(now, lastTickAt)
}

/** The number a tile's opening roll shows while it counts up: from 1 at the start to the real roll
 * at the end, `t` a share of the count's 600 ms. A roll of 1 does not move. */
export function rollUp(target: number, t: number): number {
  const p = Math.min(1, Math.max(0, t))
  return Math.max(1, Math.round(1 + (target - 1) * p))
}

/** The key the tab remembers an opening's count-up under, so a reload shows the rolls still and
 * only the first showing counts them up. */
export function openingSeenKey(gameId: string): string {
  return `aethertap:opening:${gameId}`
}

/** Whether the device asks for reduced motion, false where there is no DOM. */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** The phase of something that opens and closes with an animation: `open` while it is open,
 * `closing` for `ms` after it closes (the leaving animation plays, and it must not take taps), then
 * `closed` (unmounted). Under reduced motion the closing phase is skipped, so it unmounts at once.
 * The page keeps the thing mounted through `closing` and lets index.css animate it out. The
 * transition is derived during render, as React's "adjust state when a prop changes" pattern, and
 * only the unmount waits on a timer. */
export function useExitPhase(open: boolean, ms: number): 'open' | 'closing' | 'closed' {
  const [phase, setPhase] = useState<'open' | 'closing' | 'closed'>(open ? 'open' : 'closed')
  const [seenOpen, setSeenOpen] = useState(open)
  if (seenOpen !== open) {
    setSeenOpen(open)
    setPhase(open ? 'open' : 'closing')
  }
  useEffect(() => {
    if (phase !== 'closing') return
    const timer = setTimeout(() => setPhase('closed'), prefersReducedMotion() ? 0 : ms)
    return () => clearTimeout(timer)
  }, [phase, ms])
  return phase
}

/** The piece of the Wake Lock API the hook needs, typed here so plain http (where it is missing)
 * stays a plain false. */
interface ScreenWakeLock {
  request(type: 'screen'): Promise<{ release(): Promise<void> }>
}

/** In the Android app, gives the table the whole screen and keeps it lit while `active`; answers the
 * screen's corner radii in px, top left then clockwise, all 0 in a browser or on a square screen. */
export function useWholeScreen(active: boolean): readonly number[] {
  const [corners, setCorners] = useState<readonly number[]>(SQUARE)
  useEffect(() => {
    if (!active || !inApp) return
    let gone = false
    void native<{ corners?: number[] }>('table', { on: true })
      .then((answer) => {
        if (!gone && answer?.corners?.length === 4) setCorners(answer.corners)
      })
      .catch(() => undefined)
    return () => {
      gone = true
      void native('table', { on: false }).catch(() => undefined)
    }
  }, [active])
  return corners
}

const SQUARE = [0, 0, 0, 0] as const

/** Keeps the screen awake while `active`, and asks again when the page becomes visible. Returns
 * false where the browser has no Wake Lock, as over plain http. */
export function useScreenWakeLock(active: boolean): boolean {
  const [supported] = useState(() => inApp || 'wakeLock' in navigator)
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return
    const wakeLock = (navigator as Navigator & { wakeLock?: ScreenWakeLock }).wakeLock
    if (!wakeLock) return
    let cancelled = false
    let lock: { release(): Promise<void> } | null = null
    const request = () => {
      void wakeLock
        .request('screen')
        .then((l) => {
          if (cancelled) void l.release()
          else lock = l
        })
        .catch(() => {
          // The browser refused the lock (a hidden page, a battery saver). The menu's faint line
          // covers it, so there is nothing to do here.
        })
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') request()
    }
    request()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisible)
      if (lock) void lock.release()
    }
  }, [active])
  return supported
}
