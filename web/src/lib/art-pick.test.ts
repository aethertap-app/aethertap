import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  WILLIE_TANNER,
  artOutcome,
  backToScryfall,
  countOutcomes,
  pickArt,
  rank,
  unsearched,
  type MpcScan,
} from '@/lib/art-pick'
import type { CardView } from '@/lib/decks'
import type { Print, Slot, Slots } from '@/lib/prints'
import { card, sheet } from '@/lib/test-fixtures'

const scan = (id: string, dpi: number, change: Partial<MpcScan> = {}): MpcScan => ({
  id,
  name: `Card (${id})`,
  dpi,
  language: 'EN',
  source: 'Anyone',
  tags: [],
  ...change,
})
const pref = (change: Partial<ReturnType<typeof sheet>['art']> = {}) => ({ ...sheet().art, ...change })
const wanted = (change: Partial<ReturnType<typeof sheet>['art']> = {}) => sheet({ art: pref(change) })
const ids = (scans: MpcScan[]) => scans.map((s) => s.id)

describe('rank', () => {
  it('puts the highest DPI first when nothing is preferred', () => {
    expect(ids(rank([scan('a', 800), scan('b', 1200), scan('c', 600)], pref()))).toEqual(['b', 'a', 'c'])
  })

  it('puts a preferred contributor first, even at a lower DPI', () => {
    const scans = [scan('sharp', 1200), scan('mine', 800, { source: 'MrTeferi' })]
    expect(ids(rank(scans, pref({ contributors: ['MrTeferi'] })))[0]).toBe('mine')
  })

  it('puts the scan that matches more of what was chosen first', () => {
    const scans = [
      scan('tag-only', 1200, { tags: ['Retro'] }),
      scan('both', 800, { tags: ['Retro'], source: 'Chilli_Axe' }),
    ]
    expect(ids(rank(scans, pref({ tags: ['Retro'], contributors: ['Chilli_Axe'] })))[0]).toBe('both')
  })

  it('matches a scan against any of the contributors and any of the tags', () => {
    const scans = [
      scan('one', 1200, { source: 'A', tags: ['Retro'] }),
      scan('two', 900, { source: 'B', tags: ['Full Art'] }),
      scan('three', 1500, { source: 'C', tags: ['Other'] }),
    ]
    const prefed = pref({ contributors: ['A', 'B'], tags: ['Retro', 'Full Art'] })
    expect(ids(rank(scans, prefed))).toEqual(['one', 'two'])
  })

  it('finds an artist in the scan name, ignoring case', () => {
    const scans = [scan('other', 1200), scan('guay', 800, { name: 'Sol Ring (Rebecca Guay)' })]
    expect(ids(rank(scans, pref({ text: 'rebecca guay' })))[0]).toBe('guay')
  })

  it('takes scans in the chosen language only, or in any when none is chosen', () => {
    const scans = [scan('ja', 1200, { language: 'JA' }), scan('en', 600)]
    expect(ids(rank(scans, pref()))).toEqual(['en'])
    expect(ids(rank(scans, pref({ language: '' })))).toEqual(['ja', 'en'])
  })

  it('answers nothing when no scan matches anything chosen', () => {
    expect(rank([scan('en', 600)], pref({ tags: ['Retro'] }))).toEqual([])
  })

  it('answers nothing for nothing', () => {
    expect(rank([], pref())).toEqual([])
  })
})

/** A print of the given slots, with the cards they name. */
function printing(slots: (Slot | null)[], cards: Record<string, CardView>): Print {
  return {
    id: 1,
    name: 'P',
    deck_id: null,
    updated_at: 0,
    preset_id: null,
    sheet: sheet(),
    slots,
    cards,
    printed: {},
    exported: {},
  }
}

/** Answers MPC Autofill's batch search and the server's ask about the scans; `gone` names the
 * ones Google Drive will not give out, which the server answers null for. */
function answered(results: Record<string, MpcScan[]>, gone: string[] = []) {
  return vi.fn(async (url: unknown, init?: { body?: string }) => {
    const u = String(url)
    if (u === '/api/mpc/batch') return { ok: true, status: 200, json: async () => ({ results }) }
    if (u === '/api/mpc/first-available') {
      const body = JSON.parse(String(init?.body)) as { cards: string[][] }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          found: body.cards.map((scans) => scans.find((id) => !gone.includes(id)) ?? null),
        }),
      }
    }
    return { ok: true, status: 200 }
  })
}

const asArt = (s: MpcScan) => ({ id: s.id, name: s.name, dpi: s.dpi, source: s.source })

describe('pickArt', () => {
  afterEach(() => vi.unstubAllGlobals())
  const mpcScan = scan('scan1', 800)

  it('leaves a slot the user picked by hand alone, and searches another copy of the same card', async () => {
    vi.stubGlobal('fetch', answered({ 'Sol Ring': [mpcScan] }))
    const byHand: Slot = { card: 'c1', face: 0, art: null, by_hand: true }
    const plain: Slot = { card: 'c1', face: 0, art: null }
    const { slots, failed } = await pickArt(
      printing([byHand, plain], { c1: card({ name: 'Sol Ring' }) }),
      wanted(),
      () => {},
    )
    expect(slots[0]).toEqual(byHand)
    expect(slots[1]).toEqual({ ...plain, art: asArt(mpcScan), by_hand: false, not_found: false })
    expect(failed).toBe(0)
  })

  it('flags a card no scan can be downloaded for', async () => {
    vi.stubGlobal('fetch', answered({ 'Sol Ring': [mpcScan] }, ['scan1']))
    const missing: Slot = { card: 'c1', face: 0, art: null }
    const { slots } = await pickArt(printing([missing], { c1: card({ name: 'Sol Ring' }) }), wanted(), () => {})
    expect(slots[0]).toEqual({ ...missing, by_hand: false, not_found: true })
  })

  it('makes no request when no slot is left to search', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const byHand: Slot = { card: 'c1', face: 0, art: null, by_hand: true }
    const { slots, failed } = await pickArt(printing([byHand], { c1: card({ name: 'Sol Ring' }) }), wanted(), () => {})
    expect(slots).toEqual([byHand])
    expect(failed).toBe(0)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('moves the progress card by card inside one batch', async () => {
    vi.stubGlobal('fetch', answered({ 'Sol Ring': [mpcScan], Birds: [mpcScan] }))
    const slots: Slot[] = [
      { card: 'c1', face: 0, art: null },
      { card: 'c2', face: 0, art: null },
    ]
    const cards = { c1: card({ name: 'Sol Ring' }), c2: card({ name: 'Birds' }) }
    const seen: string[] = []
    await pickArt(printing(slots, cards), wanted(), (done, total) => seen.push(`${done}/${total}`))
    expect(seen).toEqual(['0/2', '1/2', '2/2', '2/2'])
  })

  it('flags nothing when a search fails, and counts the cards it failed on', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('down')
      }),
    )
    const missing: Slot = { card: 'c1', face: 0, art: null }
    const { slots, failed } = await pickArt(
      printing([missing, { ...missing }], { c1: card({ name: 'Sol Ring' }) }),
      wanted(),
      () => {},
    )
    expect(slots).toEqual([missing, missing])
    // Both copies of the one card are counted, however one search failed for it.
    expect(failed).toBe(2)
  })

  it('clears the flag when a later search finds art', async () => {
    vi.stubGlobal('fetch', answered({ 'Sol Ring': [mpcScan] }))
    const flagged: Slot = { card: 'c1', face: 0, art: null, not_found: true }
    const { slots } = await pickArt(printing([flagged], { c1: card({ name: 'Sol Ring' }) }), wanted(), () => {})
    expect(slots[0]).toEqual({ ...flagged, art: asArt(mpcScan), by_hand: false, not_found: false })
  })

  type Asked = {
    names: string[]
    tags: string[]
    contributors: string[]
    min_dpi: number | null
    language?: string
    text?: string
  }
  /** MPC Autofill with one answer for WillieTanner's scans and one for everything else; null fails.
   * The server's ask about the scans answers the first scan of each card. */
  function twoSearches(first: Record<string, MpcScan[]> | null, fallback: Record<string, MpcScan[]> | null) {
    const asked: Asked[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown, init?: { body?: string }) => {
        const u = String(url)
        if (u === '/api/mpc/first-available') {
          const body = JSON.parse(String(init?.body)) as { cards: string[][] }
          return { ok: true, status: 200, json: async () => ({ found: body.cards.map((scans) => scans[0] ?? null) }) }
        }
        if (u !== '/api/mpc/batch') return { ok: true, status: 200 }
        const body = JSON.parse(String(init?.body)) as Asked
        asked.push(body)
        const results = body.contributors[0] === WILLIE_TANNER ? fallback : first
        if (!results) throw new Error('down')
        return { ok: true, status: 200, json: async () => ({ results }) }
      }),
    )
    return asked
  }
  const slots0: Slot[] = [
    { card: 'c1', face: 0, art: null },
    { card: 'c2', face: 0, art: { id: 'old', name: 'Old', dpi: 600, source: 'MPC' } },
  ]
  const cards = { c1: card({ name: 'Sol Ring' }), c2: card({ name: 'Birds' }) }
  const willie = scan('willie', 500, { source: WILLIE_TANNER, language: 'JA' })
  const retro = scan('retro', 800, { source: 'MrTeferi', tags: ['Retro'] })

  it("takes WillieTanner's, whatever its DPI and language, for a card nothing chosen matches", async () => {
    const asked = twoSearches({ Birds: [retro] }, { 'Sol Ring': [willie] })
    const { slots } = await pickArt(printing(slots0, cards), wanted({ tags: ['Retro'], min_dpi: 600 }), () => {})
    expect(slots.map((s) => s?.art?.id)).toEqual(['willie', 'retro'])
    expect(asked).toMatchObject([
      { names: ['Sol Ring', 'Birds'], tags: ['Retro'], contributors: [], min_dpi: 600 },
      { names: ['Sol Ring'], tags: [], contributors: [WILLIE_TANNER], min_dpi: null },
    ])
  })

  it('flags the card nothing was found for and keeps the art the other has', async () => {
    twoSearches({}, {})
    const { slots } = await pickArt(printing(slots0, cards), wanted(), () => {})
    expect(slots[0]).toEqual({ ...slots0[0], by_hand: false, not_found: true })
    expect(slots[1]).toEqual({ ...slots0[1], by_hand: false, not_found: false })
  })

  it('keeps what a card has when a search fails, never taking it for nothing found', async () => {
    twoSearches({}, null)
    let out = await pickArt(printing(slots0, cards), wanted(), () => {})
    expect(out.slots).toEqual(slots0)
    expect(out.failed).toBe(2)
    twoSearches(null, { Birds: [willie] })
    out = await pickArt(printing(slots0, cards), wanted(), () => {})
    expect(out.slots).toEqual(slots0)
    expect(out.failed).toBe(2)
  })

  it('asks the server for the scans in rank order, six of a card at most', async () => {
    const scans = [
      scan('low', 600),
      scan('best', 1500),
      scan('mid', 900),
      scan('x', 500),
      scan('y', 400),
      scan('z', 300),
      scan('w', 200),
    ]
    const asked: string[][][] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown, init?: { body?: string }) => {
        if (String(url) === '/api/mpc/batch') {
          return { ok: true, status: 200, json: async () => ({ results: { 'Sol Ring': scans } }) }
        }
        if (String(url) === '/api/mpc/first-available') {
          asked.push((JSON.parse(String(init?.body)) as { cards: string[][] }).cards)
          return { ok: true, status: 200, json: async () => ({ found: ['best'] }) }
        }
        return { ok: true, status: 200 }
      }),
    )
    const { slots } = await pickArt(
      printing([{ card: 'c1', face: 0, art: null }], { c1: card({ name: 'Sol Ring' }) }),
      wanted(),
      () => {},
    )
    // The scans asked about are the ranked ones, best first, and no more than six of them.
    expect(asked).toEqual([[['best', 'mid', 'low', 'x', 'y', 'z']]])
    expect(slots[0]).toEqual({
      card: 'c1',
      face: 0,
      art: asArt(scan('best', 1500)),
      by_hand: false,
      not_found: false,
    })
  })

  it('asks the fallback search for the card the server answered null for', async () => {
    const asked = twoSearches({ Birds: [retro] }, { 'Sol Ring': [willie] })
    const { slots } = await pickArt(printing(slots0, cards), wanted(), () => {})
    // Sol Ring's scans answered null, so the fallback search ran for it alone.
    expect(asked.map((a) => a.names)).toEqual([['Sol Ring', 'Birds'], ['Sol Ring']])
    expect(slots.map((s) => s?.art?.id)).toEqual(['willie', 'retro'])
  })

  it('sends the chosen language and text, and not them on the fallback search', async () => {
    const asked = twoSearches({}, { 'Sol Ring': [willie], Birds: [retro] })
    await pickArt(printing(slots0, cards), wanted({ language: 'IT', text: ' Guay ' }), () => {})
    // The words go trimmed, as the ranking takes them.
    expect(asked[0]).toMatchObject({ language: 'IT', text: 'Guay' })
    // The fallback contributor accepts other languages on purpose and takes no words.
    expect(asked[1]).not.toHaveProperty('language')
    expect(asked[1]).not.toHaveProperty('text')
  })

  it('keeps the art a card has when the ask about its scans fails', async () => {
    const kept: Slot = { card: 'c1', face: 0, art: { id: 'old', name: 'Old', dpi: 600, source: 'MPC' } }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        if (String(url) === '/api/mpc/batch') {
          return { ok: true, status: 200, json: async () => ({ results: { 'Sol Ring': [mpcScan] } }) }
        }
        throw new Error('down')
      }),
    )
    const { slots, failed } = await pickArt(printing([kept], { c1: card({ name: 'Sol Ring' }) }), wanted(), () => {})
    // The failed request leaves the card what it has, counted as failed, not as nothing found.
    expect(slots).toEqual([kept])
    expect(failed).toBe(1)
  })

  it('keeps the art a card has when the server answers busy for it', async () => {
    const kept: Slot = { card: 'c1', face: 0, art: { id: 'old', name: 'Old', dpi: 600, source: 'MPC' } }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        if (String(url) === '/api/mpc/batch') {
          return { ok: true, status: 200, json: async () => ({ results: { 'Sol Ring': [mpcScan] } }) }
        }
        return { ok: true, status: 200, json: async () => ({ found: ['busy'] }) }
      }),
    )
    const { slots, failed } = await pickArt(printing([kept], { c1: card({ name: 'Sol Ring' }) }), wanted(), () => {})
    // A busy card keeps what it has too, and no fallback search runs for it.
    expect(slots).toEqual([kept])
    expect(failed).toBe(1)
  })
})

describe('artOutcome', () => {
  const slot = (source: string, dpi: number): Slot => ({ card: 'c', face: 0, art: { id: 'a', name: 'a', dpi, source } })
  it('tells what was chosen from what WillieTanner filled in, from nothing found, and from what was never searched', () => {
    // A Scryfall slot no search has touched stands for nothing.
    expect(artOutcome({ card: 'c', face: 0, art: null }, wanted())).toBeNull()
    // A Scryfall printing the user picked by hand is their choice.
    expect(artOutcome({ card: 'c', face: 0, art: null, by_hand: true }, wanted())).toBe('choice')
    // The last search found nothing for it.
    expect(artOutcome({ card: 'c', face: 0, art: null, not_found: true }, wanted())).toBe('not_found')
    expect(artOutcome(slot('Anyone', 300), wanted({ tags: ['Retro'] }))).toBe('choice')
    expect(artOutcome(slot(WILLIE_TANNER, 1200), wanted())).toBe('choice')
    expect(artOutcome(slot(WILLIE_TANNER, 800), wanted())).toBe('fallback')
    expect(artOutcome(slot(WILLIE_TANNER, 1200), wanted({ tags: ['Retro'] }))).toBe('fallback')
    expect(artOutcome(slot(WILLIE_TANNER, 800), wanted({ contributors: [WILLIE_TANNER] }))).toBe('choice')
  })
  it('counts art picked by hand under Your choice whatever its contributor', () => {
    const hand: Slot = {
      card: 'c',
      face: 0,
      art: { id: 'a', name: 'a', dpi: 400, source: WILLIE_TANNER },
      by_hand: true,
    }
    expect(artOutcome(hand, wanted({ tags: ['Retro'] }))).toBe('choice')
  })
  it('counts the slots no search has touched under all alone', () => {
    const counts = countOutcomes(
      [
        { card: 'c', face: 0, art: null },
        { card: 'c', face: 0, art: null, not_found: true },
      ],
      wanted(),
    )
    expect(counts).toEqual({ all: 2, choice: 0, fallback: 0, not_found: 1 })
  })
})

describe('backToScryfall', () => {
  it('takes the MPC art back to the Scryfall picture, keeping a by-hand printing', () => {
    const slots: Slots = [
      { card: 'a', face: 0, art: { id: 'x', name: 'x', dpi: 600, source: 's' }, by_hand: true, not_found: true },
      { card: 'b', face: 0, art: null, by_hand: true },
      { card: 'c', face: 0, art: null, not_found: true },
      null,
    ]
    expect(backToScryfall(slots)).toEqual([
      { card: 'a', face: 0, art: null, by_hand: false, not_found: false },
      { card: 'b', face: 0, art: null, by_hand: true, not_found: false },
      { card: 'c', face: 0, art: null, not_found: false },
      null,
    ])
  })
})

describe('unsearched', () => {
  it('is true while some slot still wants a search', () => {
    const mpcArt = { id: 'x', name: 'x', dpi: 600, source: 's' }
    expect(unsearched([{ card: 'a', face: 0, art: null }])).toBe(true)
    expect(unsearched([{ card: 'a', face: 0, art: null, by_hand: true }])).toBe(false)
    expect(unsearched([{ card: 'a', face: 0, art: null, not_found: true }])).toBe(false)
    expect(unsearched([{ card: 'a', face: 0, art: mpcArt }])).toBe(false)
    expect(unsearched([null])).toBe(false)
    expect(unsearched([])).toBe(false)
  })
})
