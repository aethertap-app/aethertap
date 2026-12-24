import { afterEach, describe, expect, it, vi } from 'vitest'

import { base64, deckWaits, inApp, native, writeEdges, type ScreenEdges, type WaitingChange } from '@/lib/app'

const waits = (change: Partial<WaitingChange>): WaitingChange => ({
  id: 1,
  method: 'PATCH',
  path: '/api/decks/5',
  kind: 'deck',
  about: 'Elves',
  detail: 'Renamed',
  at: 1000,
  ...change,
})

const edges = (change: Partial<ScreenEdges>): ScreenEdges => ({
  top: 50,
  bottom: 24,
  keyboard: false,
  hole: null,
  ...change,
})

describe('deckWaits', () => {
  it('finds a change to the deck or to one of its cards', () => {
    expect(deckWaits([waits({})], 5)).toBe(true)
    expect(deckWaits([waits({ path: '/api/decks/5/cards/9' })], 5)).toBe(true)
  })
  it('takes no other deck whose number starts the same', () => {
    expect(deckWaits([waits({ path: '/api/decks/55' })], 5)).toBe(false)
  })
  it('finds a deck made while offline', () => {
    expect(deckWaits([waits({ method: 'POST', path: '/api/decks', at: 77 })], -77)).toBe(true)
  })
})

describe('in a browser', () => {
  it('is not the app, and asks nothing of it', async () => {
    expect(inApp).toBe(false)
    await expect(native('state')).rejects.toThrow('This needs the Android app')
  })
})

describe('base64', () => {
  it('writes a picture without its data address', async () => {
    if (typeof FileReader === 'undefined') return
    expect(await base64(new Blob(['abc'], { type: 'image/png' }))).toBe('YWJj')
  })
})

describe('the edges of the screen', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** The page's root as writeEdges sees it, holding what it writes; no DOM exists under vitest. */
  function root() {
    const style = new Map<string, string>()
    const attrs = new Map<string, string>()
    vi.stubGlobal('document', {
      documentElement: {
        style: {
          setProperty(name: string, value: string) {
            style.set(name, value)
          },
        },
        setAttribute(name: string, value: string) {
          attrs.set(name, value)
        },
        removeAttribute(name: string) {
          attrs.delete(name)
        },
      },
    })
    return { style, attrs }
  }

  it('sets the variables and the attribute', () => {
    const page = root()
    writeEdges(edges({ keyboard: true }))
    expect(page.style.get('--edge-top')).toBe('50px')
    expect(page.style.get('--edge-bottom')).toBe('24px')
    expect(page.attrs.has('data-keyboard')).toBe(true)
  })

  it('removes the attribute when the keyboard closes', () => {
    const page = root()
    writeEdges(edges({ keyboard: true }))
    writeEdges(edges({ keyboard: false }))
    expect(page.attrs.has('data-keyboard')).toBe(false)
  })

  it('puts the title beside a hole on the right', () => {
    const page = root()
    writeEdges(edges({ hole: { left: 200, right: 360 } }))
    expect(page.style.get('--title-start')).toBe('0px')
    expect(page.style.get('--title-end')).toBe('192px')
  })

  it('takes a hole starting at 160 as the right side', () => {
    const page = root()
    writeEdges(edges({ hole: { left: 160, right: 320 } }))
    expect(page.style.get('--title-start')).toBe('0px')
    expect(page.style.get('--title-end')).toBe('152px')
  })

  it('puts the title beside a hole further left', () => {
    const page = root()
    writeEdges(edges({ hole: { left: 40, right: 200 } }))
    expect(page.style.get('--title-start')).toBe('208px')
    expect(page.style.get('--title-end')).toBe('100vw')
  })

  it('leaves the whole width for a title with no hole', () => {
    const page = root()
    writeEdges(edges({ hole: null }))
    expect(page.style.get('--title-start')).toBe('0px')
    expect(page.style.get('--title-end')).toBe('100vw')
  })

  it('leaves the page alone without edges', () => {
    const page = root()
    writeEdges(undefined)
    expect(page.style.size).toBe(0)
    expect(page.attrs.size).toBe(0)
  })
})
