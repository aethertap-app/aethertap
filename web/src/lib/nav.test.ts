import { afterEach, describe, expect, it, vi } from 'vitest'

import { openOnHome, sidebarStartsOpen } from '@/lib/nav'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('openOnHome', () => {
  it('replaces the address with Home, so the next sign in opens there', () => {
    const replaceState = vi.fn()
    vi.stubGlobal('window', { history: { replaceState, pushState: vi.fn() } })
    openOnHome()
    expect(replaceState).toHaveBeenCalledWith(null, '', '/')
  })

  it('replaces instead of pushing, so signing out adds no history entry', () => {
    const pushState = vi.fn()
    vi.stubGlobal('window', { history: { replaceState: vi.fn(), pushState } })
    openOnHome()
    expect(pushState).not.toHaveBeenCalled()
  })
})

describe('sidebarStartsOpen', () => {
  it('opens from 1280 px up when this browser never folded it', () => {
    expect(sidebarStartsOpen(1280, '')).toBe(true)
    expect(sidebarStartsOpen(1920, 'other=1; sidebar_state=true; more=2')).toBe(true)
  })
  it('stays folded when this browser last folded it', () => {
    expect(sidebarStartsOpen(1920, 'sidebar_state=false')).toBe(false)
    expect(sidebarStartsOpen(1280, 'a=1; sidebar_state=false; b=2')).toBe(false)
  })
  it('stays folded below 1280 px, folded or not', () => {
    expect(sidebarStartsOpen(1279, '')).toBe(false)
    expect(sidebarStartsOpen(800, 'sidebar_state=true')).toBe(false)
  })
  it('only the folded flag folds it', () => {
    expect(sidebarStartsOpen(1920, 'sidebar_state=falsex; sidebar_state2=true')).toBe(true)
  })
})
