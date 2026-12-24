/** Where everything on a tile of the live game sits, in px, worked out from the tile's size, the round
 * hole the middle button sits in and what the tile has to show. One
 * pure function, so the page draws exactly what the tests check: nothing over anything else, nothing
 * in the hole. Every distance is in the tile's own turned axes. */

import type { Box, TileSel } from '@/lib/game-table'

/** The table grid's gap, the ring of plum the middle button keeps round it too. */
const RING = 6
/** The least room between anything on a tile and the hole. */
const HOLE_GAP = 4
/** The tile's inner margin, its 3 px line included. */
export const TILE_PAD = 12
/** The gap between two things in a row of counters, and between two rows. */
export const ROW_GAP = 6
/** The counter opened on its own: minus, the number, plus. */
export const OPEN_W = 144
export const OPEN_H = 44

/** The middle button's width on a screen of this size: 52 px on a phone, 60 px from a tablet up. */
export function hubSize(screenW: number, screenH: number): number {
  return Math.min(screenW, screenH) < 600 ? 52 : 60
}

/** The radius of the round hole the tiles leave for a middle button of this width. */
export function holeRadius(hub: number): number {
  return hub / 2 + RING
}

/** The hole cut out of one tile: its centre from the tile's top left corner, its radius, and the
 * tile's own size. A tile far from the middle has its centre well outside it. */
export interface Hole {
  x: number
  y: number
  r: number
  w: number
  h: number
  /** The tile's corner radii in px where they follow the screen's, top left then clockwise; null keeps the
   * card radius. */
  corners?: (number | null)[]
}

/** The free stretch between `top` and `bottom` of a tile: its width inside the margins, less what the
 * hole takes, on the wider side of it. */
export function freeSpan(hole: Hole, top: number, bottom: number): { left: number; right: number } {
  let left = TILE_PAD
  let right = hole.w - TILE_PAD
  const reach = hole.r + HOLE_GAP
  const dy = Math.max(top - hole.y, hole.y - bottom, 0)
  if (dy < reach) {
    const dx = Math.sqrt(reach * reach - dy * dy)
    if (hole.x >= hole.w / 2) right = Math.min(right, hole.x - dx)
    else left = Math.max(left, hole.x + dx)
  }
  return { left, right }
}

/** The drawn width of one counter: a damage disc, or a glyph and its number in a chip. */
export function chipWidth(sel: TileSel, value: number, compact: boolean): number {
  if (sel.kind === 'damage') return compact ? 28 : 30
  return Math.max(52, Math.ceil(43 + String(value).length * 8.7))
}

/** One row of counters: which of them it holds, and the stretch it may fill. */
export interface TileRow {
  from: number
  to: number
  box: Box
}

/** Declare death as near `middle` as a free stretch lets it sit, narrower where that is all there is. */
function centred(span: { left: number; right: number }, middle: number, y: number, h: number): Box {
  const w = Math.min(DECLARE_W, span.right - span.left)
  return { x: Math.max(span.left, Math.min(span.right - w, middle - w / 2)), y, w, h }
}

export interface TilePlan {
  /** A small tile: smaller parts, one line for the change, no name over an opened counter. */
  compact: boolean
  /** The name pill: in the middle of the tile's top, or at the side the hole leaves free. */
  name: { box: Box; align: 'center' | 'left' | 'right' }
  /** The running change: under the name with where it started, or alone in a top corner. */
  change: { top: number; align: 'center' | 'left' | 'right'; inset: number }
  /** The life number's font size and the middle of the room it has. */
  life: { font: number; y: number }
  /** The Declare death button, when there is one to show: over the counters, or beside the number on a
   * tile wide and too low for both. */
  declare: Box | null
  /** The rows of counters, the last one ending with +N, Pass turn and the d20. */
  rows: TileRow[]
  /** How many counters did not fit: the N of +N. */
  hidden: number
  rowH: number
  /** Where an opened counter sits, in place of every row. */
  open: Box
  /** The tile's foot: how far up from its edge the rows end, clear of a hole there. */
  bottom: number
  /** Pass turn says only "Turn 5" where the whole of it would not leave room. */
  shortPass: boolean
  /** Pass turn's own row under the counters, on a tile too narrow for both; null when it shares theirs. */
  passRow: Box | null
}

/** The widths Pass turn may have, long and short, for turns up to three digits. */
export const PASS_W = 132
export const PASS_SHORT_W = 92
/** The Declare death button's width. */
export const DECLARE_W = 148
/** The +N chip's width. */
export const MORE_W = 40

/** The widest a digit runs against its font size. The life's own face is narrower; its fallback is
 * not. */
const DIGIT = 0.6

export function planTile(
  hole: Hole,
  has: {
    /** The widths of the counters to show, in order. */
    counters: readonly number[]
    /** Whether the tile holds the turn, and so Pass turn. */
    pass: boolean
    /** Whether Declare death shows. */
    declare: boolean
    /** How many characters the life number takes. */
    digits: number
  },
): TilePlan {
  const { w, h } = hole
  const compact = w < 300 || h < 230
  const rowH = compact ? 36 : 40
  const maxRows = h < 230 ? 1 : 2

  // A hole in the middle of the lower edge lifts the foot over it; one in a corner only shortens the
  // rows beside it.
  const mid = hole.x > w * 0.2 && hole.x < w * 0.8
  const bottom = mid && hole.y > h / 2 ? Math.max(TILE_PAD, h - hole.y + hole.r + HOLE_GAP) : TILE_PAD

  // ---- the name, and the change beside it
  const nameH = compact ? 30 : 32
  const nameTop = 8
  const nameSpan = freeSpan(hole, nameTop, nameTop + nameH)
  // The free side of a hole at the top: away from the middle button.
  const away = hole.x >= w / 2 ? 'left' : 'right'
  const overTop = mid && hole.y < h / 2 && nameSpan.right - nameSpan.left < w * 0.6
  // A small tile keeps one top corner for the change, unless the name would be cut to nothing.
  const half = Math.min(w / 2 - nameSpan.left, nameSpan.right - w / 2)
  const name: TilePlan['name'] = overTop
    ? {
        align: away,
        box: { x: nameSpan.left, y: nameTop, w: nameSpan.right - nameSpan.left, h: nameH },
      }
    : { align: 'center', box: { x: w / 2 - half, y: nameTop, w: 2 * half, h: nameH } }

  // ---- the counters, from the tile's foot up
  const shortPass = w < 280
  const passW = has.pass ? (shortPass ? PASS_SHORT_W : PASS_W) : 0
  // A narrow tile is a tall one: Pass turn takes a row of its own there.
  const alone = passW > 0 && w < 230 && h >= 200
  const tail = rowH + (passW > 0 && !alone ? passW + ROW_GAP : 0)
  const rowBox = (up: number): Box => {
    const y = h - bottom - rowH - up * (rowH + ROW_GAP)
    const { left, right } = freeSpan(hole, y, y + rowH)
    return { x: left, y, w: Math.max(0, right - left), h: rowH }
  }
  /** How many counters from `from` on fit `room`. */
  const fit = (from: number, room: number) => {
    let used = 0
    let n = from
    while (n < has.counters.length && used + has.counters[n]! <= room) {
      used += has.counters[n]! + ROW_GAP
      n++
    }
    return n
  }
  const total = has.counters.length
  const lowest = alone ? 1 : 0
  const last = rowBox(lowest)
  const lastRoom = last.w - tail - ROW_GAP
  let rows: TileRow[]
  if (fit(0, lastRoom) === total || maxRows === 1) {
    const to = fit(0, lastRoom)
    rows = [{ from: 0, to: to === total ? to : fit(0, lastRoom - MORE_W - ROW_GAP), box: last }]
  } else {
    const upper = rowBox(lowest + 1)
    const cut = fit(0, upper.w)
    const to = fit(cut, lastRoom)
    rows = [
      { from: 0, to: cut, box: upper },
      { from: cut, to: to === total ? to : fit(cut, lastRoom - MORE_W - ROW_GAP), box: last },
    ]
  }
  const footTop = rows[0]!.box.y

  // ---- the life, in what is left
  const declareH = compact ? 36 : 44
  const top = nameTop + nameH
  const over = footTop - 8 - declareH
  const beside = has.declare && over - 8 - top < 30 && w >= 340
  const free = Math.max(24, (has.declare && !beside ? over : footTop) - 8 - top)
  const font = Math.floor(Math.min(free * 0.86, w * 0.36, (w - 2 * TILE_PAD) / (Math.max(1, has.digits) * DIGIT)))
  const sideX = w / 2 + (font * DIGIT * has.digits) / 2 + 12
  // Beside the number it keeps between the name and the counters, lower where the tile is lowest.
  const sideH = Math.min(declareH, Math.max(24, footTop - top - 4))
  const declare = !has.declare
    ? null
    : beside
      ? {
          x: sideX,
          y: Math.max(top + 2, top + free / 2 - sideH / 2),
          w: Math.min(DECLARE_W, w - TILE_PAD - sideX),
          h: sideH,
        }
      : centred(freeSpan(hole, over, over + declareH), w / 2, over, declareH)

  // Under the name there is room for the whole change only where the number leaves it. Elsewhere it
  // takes a top corner, level with the name, or under it where the two would meet.
  const level = overTop || w >= 300
  const change: TilePlan['change'] =
    !compact && !overTop && free >= 160
      ? { align: 'center', top: top + 6, inset: 0 }
      : {
          align: overTop ? (away === 'left' ? 'right' : 'left') : away,
          top: level ? nameTop + 3 : top + 4,
          inset: TILE_PAD,
        }
  if (level && change.align !== 'center' && name.align === 'center') {
    // Room for the change in its corner.
    const cap = Math.min(name.box.w, w - 2 * (TILE_PAD + 56))
    name.box = { ...name.box, x: w / 2 - cap / 2, w: cap }
  }

  // An opened counter sits where the rows were, or over the hole where that reaches in from a corner.
  const open = { x: w / 2 - OPEN_W / 2, y: h - bottom - OPEN_H, w: OPEN_W, h: OPEN_H }
  const free44 = freeSpan(hole, open.y, open.y + OPEN_H)
  if (free44.left > open.x || free44.right < open.x + OPEN_W) open.y = hole.y - hole.r - HOLE_GAP - OPEN_H

  return {
    compact,
    name,
    change,
    life: { font, y: top + free / 2 },
    declare,
    rows,
    hidden: total - rows.at(-1)!.to,
    rowH,
    open,
    bottom,
    shortPass,
    passRow: alone ? rowBox(0) : null,
  }
}
