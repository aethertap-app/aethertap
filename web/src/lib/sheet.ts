import type { Sheet } from '@/lib/api'

/** A Magic card's trim, in millimetres. */
export const CARD_W = 63
export const CARD_H = 88
/** The bleed MPC Autofill scans carry on every side: an eighth of an inch. */
export const MPC_BLEED = 3.175
export const PAGE_LINE_MM = 0.28
export const MARK_SQUARE_MM = 6
export const MARK_LENGTH_MM = 9.4
export const MARK_THICK_MM = 1
/** How far cut ticks stop short of a card's corner. */
export const TICK_GAP_MM = 0.5

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/**
 * Where everything sits on one sheet, in millimetres from its top left. The preview draws from
 * this, and the export will too, so what is shown is what prints.
 */
export function layout(s: Sheet) {
  const b = s.bleed_mm
  const cellW = CARD_W + 2 * b
  const cellH = CARD_H + 2 * b
  const gridW = s.columns * cellW + (s.columns - 1) * s.gap_x_mm
  const gridH = s.rows * cellH + (s.rows - 1) * s.gap_y_mm
  const x0 = (s.page_width_mm - gridW) / 2 + s.offset_x_mm
  const y0 = (s.page_height_mm - gridH) / 2 + s.offset_y_mm
  const cells: Rect[] = []
  for (let r = 0; r < s.rows; r++)
    for (let c = 0; c < s.columns; c++)
      cells.push({ x: x0 + c * (cellW + s.gap_x_mm), y: y0 + r * (cellH + s.gap_y_mm), w: cellW, h: cellH })
  // Every distinct trim edge, for page lines; touching cards share an edge only when the gap and bleed are 0.
  const edges = (start: number, n: number, cell: number, gap: number, size: number) => [
    ...new Set(Array.from({ length: n }, (_, i) => start + i * (cell + gap) + b).flatMap((e) => [e, e + size])),
  ]
  const maxGap = (page: number, n: number, cell: number) => (n > 1 ? (page - n * cell) / (n - 1) : Infinity)
  const maxBleed = Math.min(
    ((s.page_width_mm - (s.columns - 1) * s.gap_x_mm) / s.columns - CARD_W) / 2,
    ((s.page_height_mm - (s.rows - 1) * s.gap_y_mm) / s.rows - CARD_H) / 2,
  )
  const past = x0 < 0 || y0 < 0 || x0 + gridW > s.page_width_mm || y0 + gridH > s.page_height_mm
  const warnings: string[] = []
  if (past) warnings.push('Cards run past the sheet edge')
  // Touching cards are fine while each has its bleed: a drifting cut shows the card's own art.
  if ((s.gap_x_mm === 0 || s.gap_y_mm === 0) && b === 0)
    warnings.push('No gap or bleed between cards: a cut that drifts shows the next card')
  if (s.guides && s.guide_shape !== 'ticks' && s.guide_place !== 'outside')
    warnings.push('Guides on or inside the cut line can show on the card edge')
  return {
    cells,
    perSheet: s.columns * s.rows,
    gridW,
    gridH,
    linesX: edges(x0, s.columns, cellW, s.gap_x_mm, CARD_W),
    linesY: edges(y0, s.rows, cellH, s.gap_y_mm, CARD_H),
    bottomMargin: s.page_height_mm - (y0 + gridH),
    /** How far the art reaches past the trim: the bleed, or more when it fills the gaps. */
    artBleed: b + (s.cutting.fill_gaps ? Math.min(s.gap_x_mm, s.gap_y_mm) / 2 : 0),
    fits: !past,
    maxGapX: maxGap(s.page_width_mm, s.columns, cellW),
    maxGapY: maxGap(s.page_height_mm, s.rows, cellH),
    maxBleed,
    warnings,
  }
}

/**
 * The cut ticks around one trim: each edge carried on past the corner, from TICK_GAP_MM
 * out to the guide's length, or to the middle of the space before the next card in the grid.
 * `at` is the card's place on the sheet, row by row.
 */
function tickPath(trim: Rect, s: Sheet, at: number) {
  const g = TICK_GAP_MM
  const col = at % s.columns
  const row = Math.floor(at / s.columns)
  const end = (inner: boolean, gap: number) => Math.min(g + s.guide_length_mm, inner ? s.bleed_mm + gap / 2 : Infinity)
  const [l, t, r, b] = [
    end(col > 0, s.gap_x_mm),
    end(row > 0, s.gap_y_mm),
    end(col < s.columns - 1, s.gap_x_mm),
    end(row < s.rows - 1, s.gap_y_mm),
  ]
  const { x, y } = trim
  const [x2, y2] = [x + trim.w, y + trim.h]
  return [
    l > g ? `M${x - g},${y}H${x - l}M${x - g},${y2}H${x - l}` : '',
    r > g ? `M${x2 + g},${y}H${x2 + r}M${x2 + g},${y2}H${x2 + r}` : '',
    t > g ? `M${x},${y - g}V${y - t}M${x2},${y - g}V${y - t}` : '',
    b > g ? `M${x},${y2 + g}V${y2 + b}M${x2},${y2 + g}V${y2 + b}` : '',
  ].join('')
}

/** A card guide's strokes around one trim, as SVG path data; `at` is its place on the sheet. */
export function guidePath(trim: Rect, s: Sheet, at = 0) {
  if (s.guide_shape === 'ticks') return tickPath(trim, s, at)
  const shift =
    s.guide_place === 'outside' ? s.guide_width_mm / 2 : s.guide_place === 'inside' ? -s.guide_width_mm / 2 : 0
  const x = trim.x - shift
  const y = trim.y - shift
  const w = trim.w + 2 * shift
  const h = trim.h + 2 * shift
  if (s.guide_shape === 'outline') return `M${x},${y}h${w}v${h}h${-w}Z`
  const l = s.guide_length_mm
  return [
    `M${x},${y + l}V${y}H${x + l}`,
    `M${x + w - l},${y}H${x + w}V${y + l}`,
    `M${x + w},${y + h - l}V${y + h}H${x + w - l}`,
    `M${x + l},${y + h}H${x}V${y + h - l}`,
  ].join('')
}

export const mm = (v: number) => (!Number.isFinite(v) ? 'any' : v < 0 ? 'none' : `${Math.round(v * 100) / 100} mm`)
