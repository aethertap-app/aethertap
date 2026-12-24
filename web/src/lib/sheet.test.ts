import { describe, expect, it } from 'vitest'

import { CARD_H, CARD_W, guidePath, layout, mm } from '@/lib/sheet'
import { sheet } from '@/lib/test-fixtures'

const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-9)

describe('layout', () => {
  it('places the sheet centred on the page', () => {
    const g = layout(sheet())
    expect(g.perSheet).toBe(20)
    close(g.gridW, 4 * 65 + 3 * 2.5)
    close(g.gridH, 5 * 90 + 4 * 2.5)
    close(g.cells[0]!.x, 26.25)
    close(g.cells[0]!.y, 5)
    expect(g.fits).toBe(true)
    expect(g.warnings).toEqual([])
  })

  it('works for any sheet: A4 landscape, 4 by 2, no bleed', () => {
    const s = sheet({
      page_width_mm: 297,
      page_height_mm: 210,
      columns: 4,
      rows: 2,
      bleed_mm: 0,
      gap_x_mm: 3,
      gap_y_mm: 3,
    })
    const g = layout(s)
    expect(g.cells).toHaveLength(8)
    // Centred both ways, cells exactly the card.
    close(g.cells[0]!.x, (297 - (4 * CARD_W + 3 * 3)) / 2)
    close(g.cells[0]!.y, (210 - (2 * CARD_H + 3)) / 2)
    expect(g.cells.every((c) => c.w === CARD_W && c.h === CARD_H)).toBe(true)
    // The last cell ends where the first is from the other edge.
    const last = g.cells[7]!
    close(297 - (last.x + last.w), g.cells[0]!.x)
  })

  it('cells run row by row, left to right', () => {
    const g = layout(sheet({ columns: 3, rows: 2 }))
    const [a, b, , d] = g.cells
    expect(b!.x).toBeGreaterThan(a!.x)
    close(b!.y, a!.y)
    close(d!.x, a!.x)
    expect(d!.y).toBeGreaterThan(a!.y)
  })

  it('an offset moves the whole grid', () => {
    const plain = layout(sheet())
    const moved = layout(sheet({ offset_x_mm: 4, offset_y_mm: -2 }))
    moved.cells.forEach((c, i) => {
      close(c.x, plain.cells[i]!.x + 4)
      close(c.y, plain.cells[i]!.y - 2)
    })
  })

  it('page lines sit on every trim edge, each once', () => {
    const g = layout(sheet())
    expect(g.linesX).toHaveLength(8)
    expect(g.linesY).toHaveLength(10)
    close(g.linesX[0]!, 26.25 + 1)
    close(g.linesX[1]!, 26.25 + 1 + CARD_W)
    // Touching cards with no bleed share an edge, drawn once.
    const touching = layout(sheet({ columns: 3, rows: 1, bleed_mm: 0, gap_x_mm: 0, gap_y_mm: 0 }))
    expect(touching.linesX).toHaveLength(4)
  })

  it('warns, never blocks, and says what fits', () => {
    const tooWide = layout(sheet({ columns: 5 }))
    expect(tooWide.fits).toBe(false)
    expect(tooWide.warnings).toContain('Cards run past the sheet edge')
    expect(tooWide.cells).toHaveLength(25)
    expect(layout(sheet({ gap_x_mm: 0, bleed_mm: 0 })).warnings).toContain(
      'No gap or bleed between cards: a cut that drifts shows the next card',
    )
    // Touching cards with their bleed, as the default sheet has them, are fine.
    expect(layout(sheet({ gap_x_mm: 0, gap_y_mm: 0, bleed_mm: 2 })).warnings).toHaveLength(0)
    expect(layout(sheet({ guides: true, guide_place: 'inside' })).warnings).toHaveLength(1)
    expect(layout(sheet({ guides: true, guide_place: 'outside' })).warnings).toHaveLength(0)
    // The largest gaps and bleed that still fit, for the test sheet.
    const g = layout(sheet())
    close(g.maxGapX, (320 - 4 * 65) / 3)
    close(g.maxGapY, (470 - 5 * 90) / 4)
    close(g.maxBleed, Math.min(((320 - 3 * 2.5) / 4 - CARD_W) / 2, ((470 - 4 * 2.5) / 5 - CARD_H) / 2))
    // One column or row can have any gap.
    expect(layout(sheet({ columns: 1 })).maxGapX).toBe(Infinity)
  })

  it('art fills the gaps only when asked', () => {
    close(layout(sheet()).artBleed, 1)
    const filled = sheet({ cutting: { ...sheet().cutting, fill_gaps: true }, gap_x_mm: 4, gap_y_mm: 2 })
    close(layout(filled).artBleed, 1 + 1)
  })
})

describe('guidePath', () => {
  const trim = { x: 10, y: 20, w: CARD_W, h: CARD_H }

  it('draws four corners, or the whole outline', () => {
    const corners = guidePath(trim, sheet({ guide_shape: 'corners', guide_length_mm: 3 }))
    expect(corners.match(/M/g)).toHaveLength(4)
    expect(corners).toContain('M10,23V20H13')
    expect(guidePath(trim, sheet({ guide_shape: 'outline' }))).toBe(`M10,20h${CARD_W}v${CARD_H}h${-CARD_W}Z`)
  })

  it('places the stroke inside, on or outside the cut', () => {
    const at = (place: 'inside' | 'centre' | 'outside') =>
      guidePath(trim, sheet({ guide_shape: 'outline', guide_place: place, guide_width_mm: 0.4 }))
    expect(at('centre').startsWith('M10,20')).toBe(true)
    expect(at('outside').startsWith('M9.8,19.8')).toBe(true)
    expect(at('inside').startsWith('M10.2,20.2')).toBe(true)
  })
})

describe('cut ticks', () => {
  // The default sheet: 2 mm bleed, cards touching, ticks 0.5 mm off each corner.
  const ticks_sheet = sheet({ bleed_mm: 2, gap_x_mm: 0, gap_y_mm: 0, guide_shape: 'ticks', guide_length_mm: 3 })
  const trim = { x: 28, y: 7, w: CARD_W, h: CARD_H }

  it('runs 3 mm past the grid and only to the next card inside it', () => {
    const first = guidePath(trim, ticks_sheet, 0)
    expect(first).toContain('M27.5,7H24.5')
    expect(first).toContain('M28,6.5V3.5')
    expect(first).toContain('M91.5,7H93')
    expect(first).toContain('M28,95.5V97')
    expect(first.match(/M/g)).toHaveLength(8)
  })

  it('draws none where there is no room past the gap', () => {
    const tight = sheet({ ...ticks_sheet, bleed_mm: 0.4 })
    expect(guidePath(trim, tight, 5)).toBe('')
  })
})

describe('mm', () => {
  it('reads a length, none when negative, any when unbounded', () => {
    expect(mm(2.456)).toBe('2.46 mm')
    expect(mm(-1)).toBe('none')
    expect(mm(Infinity)).toBe('any')
  })
})
