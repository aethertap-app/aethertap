import type { Sheet } from '@/lib/api'
import { CARD_H, CARD_W } from '@/lib/sheet'

/** A printed sheet's size, in millimetres. */
export interface PageSize {
  name: string
  width: number
  height: number
}

export const PAGE_SIZES: PageSize[] = [
  { name: 'Default', width: 320, height: 470 },
  { name: 'A4', width: 210, height: 297 },
  { name: 'A3', width: 297, height: 420 },
  { name: 'SRA3', width: 320, height: 450 },
  { name: 'Letter', width: 215.9, height: 279.4 },
  { name: 'Legal', width: 215.9, height: 355.6 },
  { name: 'Tabloid', width: 279.4, height: 431.8 },
  { name: 'Super B', width: 330.2, height: 482.6 },
]

/** The size with exactly the sheet's width and height, or null. */
export function pageSizeOf(sheet: Sheet): PageSize | null {
  return PAGE_SIZES.find((size) => size.width === sheet.page_width_mm && size.height === sheet.page_height_mm) ?? null
}

/** The most cards that fit one way of the sheet, cell by cell and gap by gap, 1 to 10. */
function most(page: number, cell: number, gap: number): number {
  let n = 0
  while (n < 10 && (n + 1) * cell + n * gap <= page) n += 1
  return Math.max(1, n)
}

/**
 * The sheet at the size, its columns and rows the most that fit, by the rule layout() warns by: the
 * grid stays inside the sheet with the sheet's own gaps and bleed. Nothing else in it changes.
 */
export function withPageSize(sheet: Sheet, size: PageSize): Sheet {
  const cellW = CARD_W + 2 * sheet.bleed_mm
  const cellH = CARD_H + 2 * sheet.bleed_mm
  return {
    ...sheet,
    page_width_mm: size.width,
    page_height_mm: size.height,
    columns: most(size.width, cellW, sheet.gap_x_mm),
    rows: most(size.height, cellH, sheet.gap_y_mm),
  }
}
