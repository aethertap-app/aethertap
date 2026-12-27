import { describe, expect, it } from 'vitest'

import { LAYOUTS, transposeLayout } from '@/lib/game'
import { holeInTile, type Box } from '@/lib/game-table'
import { chipWidth, freeSpan, holeRadius, hubSize, planTile, PASS_SHORT_W, PASS_W, type Hole } from '@/lib/game-tile'

const SCREENS = [
  { w: 360, h: 740 },
  { w: 412, h: 915 },
  { w: 915, h: 412 },
  { w: 800, h: 1280 },
  { w: 1280, h: 800 },
  { w: 1920, h: 1080 },
  { w: 2560, h: 1440 },
]
const TURNS = [null, 0, 90, 180, 270] as const

/** The table grid's padding and gap, in px: `p-1.5` and `gap-1.5`. */
const GRID_PAD = 6
const GRID_GAP = 6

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
 * screen of this size: transposed through `transposeLayout`, the one the table draws with, when the
 * screen is wider than tall, so this checks the turning the page does. The tile's own size is the
 * cell's, swapped when the rotation is 90 or 270. */
function tableCells(
  screenW: number,
  screenH: number,
  layout: (typeof LAYOUTS)[number],
): { x: number; y: number; w: number; h: number; rotate: 0 | 90 | 180 | 270 }[] {
  const landscape = screenW > screenH
  const drawn = landscape ? transposeLayout(layout) : layout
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

/** How deep two boxes lie over each other, in px: 0 or less when they do not. */
function overlap(a: Box, b: Box): number {
  return Math.min(a.x + a.w - b.x, b.x + b.w - a.x, a.y + a.h - b.y, b.y + b.h - a.y)
}

/** The gap between a box and the hole's edge, in px. */
function holeGap(hole: Hole, b: Box): number {
  const dx = Math.max(hole.x - (b.x + b.w), b.x - hole.x, 0)
  const dy = Math.max(hole.y - (b.y + b.h), b.y - hole.y, 0)
  return Math.hypot(dx, dy) - hole.r
}

/** Every tile of every layout offered, on every screen, read its own way and from each edge. */
function everyTile(): { tag: string; hole: Hole }[] {
  const tiles: { tag: string; hole: Hole }[] = []
  for (const screen of SCREENS)
    for (const layout of LAYOUTS.filter((l) => l.offered))
      for (const turn of TURNS)
        tableCells(screen.w, screen.h, layout).forEach((cell, seat) => {
          const at = holeInTile(
            { left: cell.x, top: cell.y, width: cell.w, height: cell.h },
            { x: screen.w / 2, y: screen.h / 2 },
            turn ?? cell.rotate,
          )
          const hole = { ...at, r: holeRadius(hubSize(screen.w, screen.h)) }
          const size = `${Math.round(at.w)}x${Math.round(at.h)}`
          tiles.push({ tag: `${screen.w}x${screen.h} ${layout.key} ${seat} from ${turn ?? 'own'} (${size})`, hole })
        })
  return tiles
}

describe('a tile laid out', () => {
  it('keeps everything off everything else, the edge and the hole, in every layout on every screen', () => {
    const failures = new Set<string>()
    for (const { tag, hole } of everyTile())
      for (const count of [0, 5, 14])
        for (const pass of [false, true])
          for (const declare of [false, true]) {
            const counters = Array.from({ length: count }, (_, i) => (i < 5 ? 30 : 61))
            const plan = planTile(hole, { counters, pass, declare, digits: 2 })
            const lifeW = plan.life.font * 0.6 * 2
            const boxes: [string, Box][] = [
              ['name', plan.name.box],
              // The number's ink: capitals stand about 0.7 of the font size tall.
              [
                'life',
                {
                  x: hole.w / 2 - lifeW / 2,
                  y: plan.life.y - plan.life.font * 0.36,
                  w: lifeW,
                  h: plan.life.font * 0.72,
                },
              ],
              ...plan.rows.map((row, i): [string, Box] => [`row ${i}`, row.box]),
            ]
            if (plan.declare) boxes.push(['declare', plan.declare])
            if (plan.passRow) boxes.push(['pass', plan.passRow])
            const why = `${tag} ${count}${pass ? ' pass' : ''}${declare ? ' declare' : ''}`
            boxes.forEach(([name, box], i) => {
              for (const [other, o] of boxes.slice(i + 1))
                if (overlap(box, o) > 1) failures.add(`${why}: ${name} on ${other}`)
              if (Math.min(box.x, box.y, hole.w - box.x - box.w, hole.h - box.y - box.h) < 3)
                failures.add(`${why}: ${name} off the tile`)
              if (holeGap(hole, box) < 0) failures.add(`${why}: ${name} in the hole`)
            })
            if (holeGap(hole, plan.open) < 0) failures.add(`${why}: the opened counter in the hole`)
            if (plan.declare && plan.declare.w < 105) failures.add(`${why}: Declare death cut to ${plan.declare.w}`)
            if (plan.name.box.w < 60) failures.add(`${why}: no room for the name`)
            if (plan.life.font < 20) failures.add(`${why}: life at ${plan.life.font} px`)
            // The last row holds what it promises, with its tail.
            const row = plan.rows.at(-1)!
            const held = counters.slice(row.from, row.to).reduce((sum, width) => sum + width + 6, 0)
            const tail =
              plan.rowH +
              (pass && !plan.passRow ? (plan.shortPass ? PASS_SHORT_W : PASS_W) + 6 : 0) +
              (plan.hidden > 0 ? 46 : 0)
            if (held + tail > row.box.w + 1)
              failures.add(`${why}: the last row runs over by ${held + tail - row.box.w}`)
          }
    expect([...failures].slice(0, 30)).toEqual([])
  })

  it('fills one row on a short tile and two on a tall one, then counts the rest', () => {
    const far = { x: -300, y: -300, r: 36 }
    const ten = Array.from({ length: 10 }, () => 60)
    const short = planTile({ ...far, w: 420, h: 200 }, { counters: ten, pass: false, declare: false, digits: 2 })
    expect(short.rows).toHaveLength(1)
    expect(short.rows[0]!.to + short.hidden).toBe(10)
    expect(short.hidden).toBeGreaterThan(0)
    const tall = planTile({ ...far, w: 420, h: 390 }, { counters: ten, pass: false, declare: false, digits: 2 })
    expect(tall.rows).toHaveLength(2)
    expect(tall.hidden).toBeLessThan(short.hidden)
    const few = planTile({ ...far, w: 420, h: 390 }, { counters: [30, 30, 30], pass: true, declare: false, digits: 2 })
    expect(few.rows).toHaveLength(1)
    expect(few.hidden).toBe(0)
  })

  it('makes room for Declare death by shrinking the number', () => {
    const hole = { x: 420, y: -3, r: 36, w: 420, h: 390 }
    const has = { counters: [30, 30, 30], pass: false, digits: 1 }
    const alive = planTile(hole, { ...has, declare: false })
    const dying = planTile(hole, { ...has, declare: true })
    expect(alive.declare).toBeNull()
    expect(dying.life.font).toBeLessThanOrEqual(alive.life.font)
    expect(dying.life.y).toBeLessThan(alive.life.y)
  })

  it('puts the name at the side where the middle button takes the top', () => {
    const plan = planTile(
      { x: 150, y: -3, r: 32, w: 300, h: 196 },
      { counters: [], pass: false, declare: false, digits: 2 },
    )
    expect(plan.name.align).toBe('left')
    expect(plan.change.align).toBe('right')
  })

  it('gives a row the wider side of the hole', () => {
    expect(freeSpan({ x: 300, y: 200, r: 36, w: 300, h: 200 }, 150, 190).right).toBeLessThan(270)
    expect(freeSpan({ x: 300, y: 200, r: 36, w: 300, h: 200 }, 0, 40)).toEqual({ left: 12, right: 288 })
  })

  it('counts a chip by its digits, and a disc by the tile', () => {
    const poison = { kind: 'counter', counter: 'poison' } as const
    expect(chipWidth(poison, 120, false)).toBeGreaterThan(chipWidth(poison, 1, false))
    expect(chipWidth({ kind: 'damage', from: 1, commander: 0 }, 21, true)).toBe(28)
  })
})
