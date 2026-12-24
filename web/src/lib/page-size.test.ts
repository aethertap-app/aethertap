import { describe, expect, it } from 'vitest'

import { PAGE_SIZES, pageSizeOf, withPageSize } from '@/lib/page-size'
import { layout } from '@/lib/sheet'
import { sheet } from '@/lib/test-fixtures'

/** The sheet the sizes are filled on: 2 mm bleed and no gaps. */
const bare = sheet({ bleed_mm: 2, gap_x_mm: 0, gap_y_mm: 0 })

const size = (name: string) => PAGE_SIZES.find((s) => s.name === name)!

describe('page sizes', () => {
  it('finds the size by its exact millimetres', () => {
    expect(pageSizeOf(sheet())?.name).toBe('Default')
    expect(pageSizeOf(sheet({ page_width_mm: 210, page_height_mm: 297 }))?.name).toBe('A4')
    expect(pageSizeOf(sheet({ page_width_mm: 210, page_height_mm: 296 }))).toBeNull()
  })

  it('fills each size with the most cards that fit', () => {
    const most: [string, number, number][] = [
      ['Default', 4, 5],
      ['A4', 3, 3],
      ['Letter', 3, 3],
      ['A3', 4, 4],
      ['SRA3', 4, 4],
    ]
    for (const [name, columns, rows] of most) {
      const s = withPageSize(bare, size(name))
      expect([s.columns, s.rows], name).toEqual([columns, rows])
    }
  })

  it('leaves every size without a size warning from layout', () => {
    for (const s of PAGE_SIZES) {
      const sheetAt = withPageSize(bare, s)
      expect(layout(sheetAt).warnings, s.name).not.toContain('Cards run past the sheet edge')
    }
  })

  it('gives wide gaps fewer cards', () => {
    const wide = withPageSize(sheet({ bleed_mm: 2, gap_x_mm: 10, gap_y_mm: 10 }), size('Default'))
    const tight = withPageSize(bare, size('Default'))
    expect(wide.columns).toBe(tight.columns)
    expect(wide.rows).toBeLessThan(tight.rows)
  })

  it('changes nothing else in the sheet', () => {
    const s = withPageSize(bare, size('A4'))
    expect(s.page_width_mm).toBe(210)
    expect(s.page_height_mm).toBe(297)
    expect(s.bleed_mm).toBe(2)
    expect(s.gap_x_mm).toBe(0)
    expect(s.dpi).toBe(1200)
    expect(s.cutting.cut_spot).toBe('CutContour')
  })

  it('stays between one and ten cards each way', () => {
    const huge = withPageSize(bare, { name: 'Huge', width: 1000, height: 1000 })
    expect([huge.columns, huge.rows]).toEqual([10, 10])
    const tiny = withPageSize(bare, { name: 'Tiny', width: 50, height: 50 })
    expect([tiny.columns, tiny.rows]).toEqual([1, 1])
  })
})
