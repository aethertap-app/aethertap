import { describe, expect, it, vi } from 'vitest'

import { settleAfterSearch } from '@/lib/search-focus'

/** A focused element and a results anchor that record what the page does to them. */
function stage() {
  const active = { blur: vi.fn() }
  const anchor = { scrollIntoView: vi.fn() }
  return {
    active: active as unknown as HTMLElement,
    anchor: anchor as unknown as Element,
    spies: { active, anchor },
  }
}

describe('settleAfterSearch', () => {
  it('closes the keyboard and comes back to the first result when the page had scrolled', () => {
    const { active, anchor, spies } = stage()
    settleAfterSearch({ scrolled: true, active, anchor })
    expect(spies.active.blur).toHaveBeenCalledOnce()
    expect(spies.anchor.scrollIntoView).toHaveBeenCalledOnce()
  })

  it('only closes the keyboard when the user was already at the results', () => {
    const { active, anchor, spies } = stage()
    settleAfterSearch({ scrolled: false, active, anchor })
    expect(spies.active.blur).toHaveBeenCalledOnce()
    expect(spies.anchor.scrollIntoView).not.toHaveBeenCalled()
  })

  it('does nothing when nothing is focused and no results are on the page', () => {
    expect(() => settleAfterSearch({ scrolled: true, active: null, anchor: null })).not.toThrow()
  })
})
