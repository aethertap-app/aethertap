import { describe, expect, it } from 'vitest'

import { copyPresetName, withPageSetup } from '@/lib/presets'
import { sheet } from '@/lib/test-fixtures'

describe('copyPresetName', () => {
  it('is the preset\u2019s name with " copy" behind', () => {
    expect(copyPresetName('Letter')).toBe('Letter copy')
  })
})

describe('withPageSetup', () => {
  it("is the preset's page with the sheet's art, upscaling and DPI", () => {
    const preset = sheet({ page_width_mm: 300, dpi: 2400, dpi_auto: false })
    const current = sheet({ page_width_mm: 200, dpi: 900, dpi_auto: true })
    const out = withPageSetup(current, preset)
    // The page is the preset's.
    expect(out.page_width_mm).toBe(300)
    // The art, the upscaling and the DPI are the sheet's.
    expect(out.art).toEqual(current.art)
    expect(out.ai).toEqual(current.ai)
    expect(out.dpi).toBe(900)
    expect(out.dpi_auto).toBe(true)
  })
})
