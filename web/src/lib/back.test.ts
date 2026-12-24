import { afterEach, describe, expect, it, vi } from 'vitest'

import { closeTop } from '@/lib/back'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The page as closeTop sees it, with a listener that prevents the event or not: no DOM exists
 * under vitest. */
function page(prevented: boolean) {
  class FakeEvent {
    defaultPrevented = false
    preventDefault() {
      this.defaultPrevented = true
    }
  }
  vi.stubGlobal('KeyboardEvent', FakeEvent)
  vi.stubGlobal('document', {
    activeElement: null,
    body: {
      dispatchEvent(event: FakeEvent) {
        if (prevented) event.preventDefault()
      },
    },
  })
}

describe('closeTop', () => {
  it('is true when a listener prevents the event', () => {
    page(true)
    expect(closeTop()).toBe(true)
  })
  it('is false when nothing does', () => {
    page(false)
    expect(closeTop()).toBe(false)
  })
})
