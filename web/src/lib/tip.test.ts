import { describe, expect, it } from 'vitest'
import { tipStealsTap } from '@/lib/tip'

describe('tipStealsTap', () => {
  it('eats the tap only where nothing hovers and the tip is not tap-through', () => {
    // A phone: the tap opens the tooltip instead of what it sits on.
    expect(tipStealsTap(false, false)).toBe(true)
    // A desktop: hover opens the tooltip, so the tap is left alone.
    expect(tipStealsTap(true, false)).toBe(false)
    // A print in the card preview: the tap must select, with or without hover.
    expect(tipStealsTap(false, true)).toBe(false)
    expect(tipStealsTap(true, true)).toBe(false)
  })
})
