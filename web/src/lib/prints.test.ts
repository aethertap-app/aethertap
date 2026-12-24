import { QueryObserver } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  autoDpi,
  draftUnsaved,
  minDpi,
  missingArt,
  moveSlot,
  printChangeOptions,
  printKey,
  settleCounts,
  slotDpi,
  slotImage,
  slotQuality,
  slotsEqual,
  unfoundCards,
  wheelZoom,
  willUpscale,
  withAutoDpi,
  withPickedCards,
  wrapName,
  type Print,
  type Slot,
  type Slots,
} from '@/lib/prints'
import { api, queryClient } from '@/lib/api'
import { card, sheet } from '@/lib/test-fixtures'

const slot = (card: string, extra: Partial<Slot> = {}): Slot => ({ card, face: 0, art: null, ...extra })
const art = { id: 'a', name: 'A', dpi: 600, source: 'MPC' }
const face = card({ image: '/img/scryfall/normal/sol.jpg', back_image: '/img/scryfall/normal/back.jpg' })

describe('slotsEqual', () => {
  it('matches identical slots, empty slots and order', () => {
    const a: Slots = [slot('x'), null, slot('y', { face: 1, art, origin: 3 })]
    expect(slotsEqual(a, [slot('x'), null, slot('y', { face: 1, art, origin: 3 })])).toBe(true)
    expect(slotsEqual(a, [null, slot('x'), slot('y', { face: 1, art, origin: 3 })])).toBe(false)
    expect(slotsEqual(a, [slot('x'), null])).toBe(false)
  })

  it('sees art and printing changes', () => {
    expect(slotsEqual([slot('x', { art })], [slot('x')])).toBe(false)
    expect(slotsEqual([slot('x', { art })], [slot('x', { art: { ...art, dpi: 1200 } })])).toBe(false)
    expect(slotsEqual([slot('x')], [slot('y')])).toBe(false)
    expect(slotsEqual([slot('x', { origin: null })], [slot('x')])).toBe(true)
  })

  it('sees the by hand and not found flags', () => {
    expect(slotsEqual([slot('x', { by_hand: true })], [slot('x')])).toBe(false)
    expect(slotsEqual([slot('x', { by_hand: true })], [slot('x', { by_hand: true })])).toBe(true)
    expect(slotsEqual([slot('x', { not_found: true })], [slot('x')])).toBe(false)
    // Absent and false are the same.
    expect(slotsEqual([slot('x')], [slot('x', { by_hand: false, not_found: false })])).toBe(true)
  })
})

describe('draftUnsaved', () => {
  it('is false while the draft equals the saved slots', () => {
    const saved: Slots = [slot('x'), null]
    expect(draftUnsaved([slot('x'), null], saved)).toBe(false)
    expect(draftUnsaved([slot('x', { art }), null], saved)).toBe(true)
  })

  it('counts a by-hand pick as a change', () => {
    expect(draftUnsaved([slot('x', { by_hand: true })], [slot('x')])).toBe(true)
  })
})

describe('slotImage', () => {
  it('prints MPC art when the slot has it', () => {
    expect(slotImage(slot('x', { art }), face)).toBe('/img/mpc/a?w=400')
  })

  it("prints the card's Scryfall picture when the slot has no MPC art", () => {
    // The picture as it is cut, the server filling the corners, a JPG.
    const square = '/img/scryfall/normal/sol.jpg?square=true'
    expect(slotImage(slot('x'), face)).toBe(square)
  })

  it('answers null when Scryfall has no picture of the face', () => {
    // The sheet shows a placeholder then.
    expect(slotImage(slot('x'), card())).toBe(null)
    expect(slotImage(slot('x'), undefined)).toBe(null)
  })

  it('prints the back face from its own picture', () => {
    expect(slotImage(slot('x', { face: 1 }), face)).toBe('/img/scryfall/normal/back.jpg?square=true')
  })
})

describe('wrapName', () => {
  it('keeps a name that fits on one line', () => {
    expect(wrapName('Sol Ring')).toEqual(['Sol Ring'])
  })

  it('breaks a long name into lines of at most 26 characters', () => {
    expect(wrapName('Delver of Secrets Insectile Aberration transforms at once')).toEqual([
      'Delver of Secrets',
      'Insectile Aberration',
      'transforms at once',
    ])
  })

  it('answers nothing for nothing', () => {
    expect(wrapName('')).toEqual([])
  })
})

describe('slotDpi', () => {
  it("is the art's, or Scryfall's when the slot has no art", () => {
    expect(slotDpi(slot('x', { art }))).toBe(600)
    expect(slotDpi(slot('x'))).toBe(300)
  })
})

describe('willUpscale', () => {
  it('takes every card, or only the art below the export, and none while it is off', () => {
    const ai = (enabled: boolean, apply: 'all' | 'low_res') =>
      sheet({ dpi: 600, ai: { enabled, double_pass: false, apply } })
    expect(willUpscale(300, ai(false, 'all'))).toBe(false)
    expect(willUpscale(1200, ai(true, 'all'))).toBe(true)
    expect(willUpscale(300, ai(true, 'low_res'))).toBe(true)
    expect(willUpscale(600, ai(true, 'low_res'))).toBe(false)
  })
})

describe('settleCounts', () => {
  it("shows the print's new counts at once and reads other open prints again", () => {
    const print = { id: 1, printed: { sol: 2 } } as unknown as Print
    queryClient.setQueryData(printKey(1), { id: 1, printed: {} })
    queryClient.setQueryData(printKey(2), { id: 2, printed: {} })
    settleCounts(print)
    expect(queryClient.getQueryData(printKey(1))).toEqual(print)
    expect(queryClient.getQueryState(printKey(1))?.isInvalidated).toBe(false)
    expect(queryClient.getQueryState(printKey(2))?.isInvalidated).toBe(true)
    queryClient.clear()
  })
})

describe('moveSlot', () => {
  const list = ['a', 'b', 'c', 'd']
  it('takes the place of the next card, which steps aside', () => {
    expect(moveSlot(list, 0, 1)).toEqual(['b', 'a', 'c', 'd'])
    expect(moveSlot(list, 1, 2)).toEqual(['a', 'c', 'b', 'd'])
  })
  it('takes the place of the card before it, in either direction', () => {
    expect(moveSlot(list, 2, 1)).toEqual(['a', 'c', 'b', 'd'])
    expect(moveSlot(list, 3, 2)).toEqual(['a', 'b', 'd', 'c'])
  })
  it('moves far forward and far back', () => {
    expect(moveSlot(list, 0, 3)).toEqual(['b', 'c', 'd', 'a'])
    expect(moveSlot(list, 3, 0)).toEqual(['d', 'a', 'b', 'c'])
  })
  it('drops on the empty slot after the last card last', () => {
    expect(moveSlot(['a', 'b', null], 0, 2)).toEqual(['b', null, 'a'])
  })
  it('leaves the slots as they are when dropped on itself', () => {
    expect(moveSlot(list, 1, 1)).toEqual(list)
  })
})

describe('wheelZoom', () => {
  /** A stand-in element that keeps the wheel listener and the options it was attached with. */
  function aHost() {
    let listener: ((event: WheelEvent) => void) | undefined
    let options: { passive: boolean } | undefined
    return {
      addEventListener: (_type: 'wheel', l: (event: WheelEvent) => void, opts: { passive: boolean }) => {
        listener = l
        options = opts
      },
      removeEventListener: (_type: 'wheel', l: (event: WheelEvent) => void) => {
        if (listener === l) listener = undefined
      },
      current: () => listener,
      options: () => options,
    }
  }
  /** A wheel event as a plain object, with whether it was held back. */
  function aWheel(ctrlKey: boolean, deltaY: number) {
    let held = false
    const event = { ctrlKey, deltaY, preventDefault: () => (held = true) }
    return { event: event as unknown as WheelEvent, held: () => held }
  }

  it('attaches the native listener with passive off, so the page is not zoomed too', () => {
    const host = aHost()
    const stop = wheelZoom(host, () => {})
    expect(host.options()).toEqual({ passive: false })
    stop()
    expect(host.current()).toBeUndefined()
  })
  it('zooms on Ctrl and the wheel, up and down', () => {
    const host = aHost()
    const factors: number[] = []
    wheelZoom(host, (factor) => factors.push(factor))
    const up = aWheel(true, -100)
    host.current()!(up.event)
    const down = aWheel(true, 100)
    host.current()!(down.event)
    expect(factors).toEqual([1.1, 1 / 1.1])
    expect(up.held()).toBe(true)
    expect(down.held()).toBe(true)
  })
  it('leaves the wheel to the page without Ctrl', () => {
    const host = aHost()
    const factors: number[] = []
    wheelZoom(host, (factor) => factors.push(factor))
    const plain = aWheel(false, -100)
    host.current()!(plain.event)
    expect(plain.held()).toBe(false)
    expect(factors).toEqual([])
  })
})

describe('printChangeOptions', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    queryClient.clear()
  })

  /** A print to seed and restore, id 900 for these tests alone. */
  const aPrint = (name: string): Print => ({
    id: 900,
    name,
    deck_id: null,
    updated_at: 0,
    preset_id: null,
    sheet: sheet(),
    slots: [],
    cards: {},
    printed: {},
    exported: {},
  })

  /** The saved print on the server, read again by name. */
  let onServer: Print
  /** The answers the two gated PATCHes wait for; the no-ops keep them callable before the gates. */
  let openFirst: () => void = () => {}
  let openSecond: () => void = () => {}
  let firstGate: Promise<void> = Promise.resolve()
  let secondGate: Promise<void> = Promise.resolve()

  /** Answers every request of the tests: the two gated PATCHes by their body, one refused outright,
   * and one GET that reads the print back. */
  function answers() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: unknown, init?: { body?: unknown }) => {
        expect(String(path)).toBe('/api/prints/900')
        if (init?.body !== undefined) {
          const change = JSON.parse(String(init.body)) as { name?: string }
          if (change.name === 'first') {
            await firstGate
            return { ok: false, status: 400, json: async () => ({ error: 'Not allowed' }) }
          }
          if (change.name === 'only') return { ok: false, status: 400, json: async () => ({ error: 'Not allowed' }) }
          await secondGate
          return { ok: true, status: 200, json: async () => aPrint('server') }
        }
        return { ok: true, status: 200, json: async () => onServer }
      }),
    )
  }

  /** A view of the print, kept fresh so it does not read it until the tests say so. */
  function watching() {
    const observer = new QueryObserver(queryClient, {
      queryKey: printKey(900),
      queryFn: () => api<Print>('/api/prints/900'),
      initialData: aPrint('saved'),
      staleTime: Infinity,
    })
    const stop = observer.subscribe(() => {})
    return stop
  }

  it('a refusal alone puts the print back as it was', async () => {
    answers()
    onServer = aPrint('saved')
    const stop = watching()
    const change = queryClient.getMutationCache().build(queryClient, printChangeOptions(900))
    await change.execute({ name: 'only' }).catch(() => {})
    expect(queryClient.getQueryData(printKey(900))).toEqual(aPrint('saved'))
    stop()
  })

  it('a refusal while a newer change is on its way does not overwrite it: the print is read again after the last', async () => {
    answers()
    onServer = aPrint('saved')
    firstGate = new Promise<void>((r) => (openFirst = r))
    secondGate = new Promise<void>((r) => (openSecond = r))
    const stop = watching()
    const options = printChangeOptions(900)
    const first = queryClient.getMutationCache().build(queryClient, options)
    const second = queryClient.getMutationCache().build(queryClient, options)
    const one = first.execute({ name: 'first' }).catch(() => {})
    const two = second.execute({ name: 'second' }).catch(() => {})
    await vi.waitFor(() => expect(queryClient.isMutating()).toBe(2))
    // The first is refused while the second is still on its way: the newer guess stays on screen.
    openFirst()
    await one
    expect(queryClient.getQueryData<Print>(printKey(900))?.name).toBe('second')
    // The last change ends with the server's answer, and then the print is read from the server once.
    onServer = aPrint('reread')
    openSecond()
    await two
    await vi.waitFor(() => expect(queryClient.getQueryData<Print>(printKey(900))?.name).toBe('reread'))
    stop()
  })
})

describe('the DPI that follows the art', () => {
  const at = (dpi: number): Slot => ({ card: 'c', face: 0, art: { id: 'a', name: 'a', dpi, source: 's' } })
  const bare: Slot = { card: 'c', face: 0, art: null }

  it('is the highest of the art, rounded down to one offered', () => {
    expect(autoDpi([at(610), bare, null, at(800)])).toBe(600)
    expect(autoDpi([at(1210)])).toBe(1200)
    expect(autoDpi([at(1200)])).toBe(1200)
    expect(autoDpi([at(200)])).toBe(300)
    expect(autoDpi([at(4000)])).toBe(2400)
    expect(autoDpi([bare])).toBe(300)
    expect(autoDpi([bare, null])).toBe(300)
    expect(autoDpi([null])).toBeNull()
  })

  it('changes the sheet only while it is automatic and there is a card', () => {
    expect(withAutoDpi(sheet({ dpi: 600, dpi_auto: true }), [at(1000)]).dpi).toBe(900)
    // A card with no art prints Scryfall's 300 DPI.
    expect(withAutoDpi(sheet({ dpi: 600, dpi_auto: true }), [bare]).dpi).toBe(300)
    expect(withAutoDpi(sheet({ dpi: 600, dpi_auto: false }), [at(800)]).dpi).toBe(600)
    expect(withAutoDpi(sheet({ dpi: 600, dpi_auto: true }), [null]).dpi).toBe(600)
  })

  it('never goes under 1200 while the export upscales', () => {
    const ai = { enabled: true, double_pass: false, apply: 'low_res' as const }
    expect(withAutoDpi(sheet({ dpi: 600, dpi_auto: true, ai }), [bare]).dpi).toBe(1200)
    expect(withAutoDpi(sheet({ dpi: 600, dpi_auto: true, ai }), [at(1800)]).dpi).toBe(1800)
    expect(withAutoDpi(sheet({ dpi: 600, dpi_auto: false, ai }), [bare]).dpi).toBe(600)
    expect(withAutoDpi(sheet({ dpi: 600, dpi_auto: true }), [bare]).dpi).toBe(300)
  })

  it('does not raise the least DPI of the next search', () => {
    expect(minDpi(sheet({ dpi: 1800, dpi_auto: true }))).toBe(600)
    expect(minDpi(sheet({ dpi: 1800, dpi_auto: false }))).toBe(1800)
    expect(minDpi(sheet({ art: { ...sheet().art, min_dpi: 900 } }))).toBe(900)
  })

  it('tells matching art from lower art', () => {
    const s = sheet({ dpi: 1200 })
    // A card with no art prints Scryfall's 300 DPI; only a null slot has no quality.
    expect([at(1200), at(1199), bare, null].map((x) => slotQuality(x, s))).toEqual(['matching', 'lower', 'lower', null])
  })
})

it('names each card with no art once, by its face', () => {
  const slots: Slot[] = [
    { card: 'a', face: 1, art: null },
    { card: 'b', face: 0, art: null },
    { card: 'b', face: 0, art: null },
  ]
  // Neither card has a picture, and neither slot holds MPC art.
  const print = { slots, cards: { a: card({ name: 'Front // Back' }), b: card({ name: 'Opt' }) } }
  expect(missingArt(print)).toEqual(['Back', 'Opt'])
  // A card with a Scryfall picture, or a slot with MPC art, has art to print.
  const pictured = {
    slots: [
      { card: 'a', face: 0, art: null },
      { card: 'b', face: 0, art },
    ] as Slot[],
    cards: { a: card({ name: 'Opt', image: '/img/opt.jpg' }), b: card({ name: 'Opt' }) },
  }
  expect(missingArt(pictured)).toEqual([])
})

describe('unfoundCards', () => {
  it('lists the cards a search found nothing for, and those with no picture, once each, in slot order', () => {
    const slots: Slots = [
      // Two copies of one card nothing was found for: one entry, the first slot's.
      { card: 'a', face: 0, art: null, not_found: true },
      { card: 'a', face: 0, art: null, not_found: true },
      // A card nothing was found for that keeps its MPC art: it has a picture.
      { card: 'b', face: 0, art: { id: 'a', name: 'A', dpi: 600, source: 'MPC' }, not_found: true },
      null,
      null,
      null,
      null,
      // A card with no picture at all, on the second sheet.
      { card: 'c', face: 0, art: null },
    ]
    const print = {
      slots,
      cards: {
        a: card({ name: 'Sol Ring' }),
        b: card({ name: 'Opt', image: '/img/opt.jpg' }),
        c: card({ name: 'Bare' }),
      },
    }
    expect(unfoundCards(print, 4)).toEqual([
      { name: 'Sol Ring', index: 0, sheet: 1, picture: false },
      { name: 'Opt', index: 2, sheet: 1, picture: true },
      { name: 'Bare', index: 7, sheet: 2, picture: false },
    ])
  })
})

describe('withPickedCards', () => {
  it('gives a printing picked by hand its picture, and keeps it out of missingArt and unfoundCards', () => {
    // The slot names a printing the print holds no data for yet: a pick the save has not brought back.
    const picked = card({ image: '/img/new.png' })
    const slot: Slot = { card: picked.id, face: 0, art: null, by_hand: true }
    const print: Pick<Print, 'slots' | 'cards'> = { slots: [slot], cards: {} }
    const shown = { ...print, cards: withPickedCards(print, { [picked.id]: picked }) }
    expect(slotImage(slot, shown.cards[picked.id])).toBe('/img/new.png?square=true')
    expect(missingArt(shown)).toEqual([])
    expect(unfoundCards(shown, 4)).toEqual([])
  })
})
