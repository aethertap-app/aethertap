import { describe, expect, it } from 'vitest'

import { EMPTY, SPOILERS, searchPress, spoilersSort, toQuery, toggleColour } from '@/lib/search-query'

describe('toQuery', () => {
  it('writes nothing for no filters', () => {
    expect(toQuery(EMPTY)).toBe('')
  })

  it('asks for cards not out yet, no reprints, for spoilers', () => {
    expect(toQuery(SPOILERS)).toBe('date>today not:reprint')
    expect(toQuery({ ...SPOILERS, colours: ['U'] })).toContain('date>today not:reprint')
  })

  it('writes each filter as Scryfall reads it', () => {
    expect(
      toQuery({
        ...EMPTY,
        name: 'goblin',
        text: 'draw a card',
        type: 'legendary creature',
        vibe: 'Forest, flower',
        colours: ['R', 'G'],
        colourMode: '<=',
        valueOp: '<=',
        value: '3',
        rarity: ['rare', 'mythic'],
        keywords: ['Toxic', 'First strike'],
        set: 'MH3',
        format: 'commander',
        gameChangers: true,
      }),
    ).toBe(
      'goblin o:"draw a card" t:legendary t:creature art:forest art:flower c<=RG -c:W -c:U -c:B mv<=3 (r:rare or r:mythic) kw:toxic kw:"first strike" e:mh3 f:commander is:gamechanger',
    )
  })

  it('reads colours as the colour identity for commanders only', () => {
    expect(toQuery({ ...EMPTY, colours: ['B'], colourMode: '=', commanders: true })).toBe('is:commander id=B')
    expect(toQuery({ ...EMPTY, colours: ['R', 'G'], colourMode: '<=', commanders: true })).toBe('is:commander id<=RG')
    expect(toQuery({ ...EMPTY, commanders: true })).toBe('is:commander')
  })

  it('lists colours in Including as one term, with no exclusions', () => {
    expect(toQuery({ ...EMPTY, colours: ['R', 'G'], colourMode: '>=' })).toBe('c>=RG')
  })

  it('lists colours in Exactly with an exclusion per colour not picked', () => {
    expect(toQuery({ ...EMPTY, colours: ['B'], colourMode: '=' })).toBe('c=B -c:W -c:U -c:R -c:G')
    expect(toQuery({ ...EMPTY, colours: ['R'], colourMode: '=' })).toBe('c=R -c:W -c:U -c:B -c:G')
    expect(toQuery({ ...EMPTY, colours: ['R', 'G'], colourMode: '=' })).toBe('c=RG -c:W -c:U -c:B')
    // Every colour picked: nothing left to exclude.
    expect(toQuery({ ...EMPTY, colours: ['W', 'U', 'B', 'R', 'G'], colourMode: '=' })).toBe('c=WUBRG')
  })

  it('lists colours in At most with the same exclusions', () => {
    expect(toQuery({ ...EMPTY, colours: ['R', 'G'], colourMode: '<=' })).toBe('c<=RG -c:W -c:U -c:B')
  })

  it('writes C alone as colourless with no coloured cards, in any mode', () => {
    for (const colourMode of ['>=', '=', '<='] as const)
      expect(toQuery({ ...EMPTY, colours: ['C'], colourMode })).toBe('c=C -c>=1')
  })

  it('writes C alone as the identity for commanders only, in any mode', () => {
    for (const colourMode of ['>=', '=', '<='] as const)
      expect(toQuery({ ...EMPTY, colours: ['C'], colourMode, commanders: true })).toBe('is:commander id=C')
  })

  it('never writes C and a colour in one term', () => {
    expect(toQuery({ ...EMPTY, colours: ['C', 'R'], colourMode: '=' })).toBe('c=R -c:W -c:U -c:B -c:G')
    expect(toQuery({ ...EMPTY, colours: ['C', 'R'], colourMode: '=', commanders: true })).toBe('is:commander id=R')
  })

  it('leaves out a mana value that is not a number', () => {
    expect(toQuery({ ...EMPTY, value: 'two' })).toBe('')
  })
})

describe('toggleColour', () => {
  it('lets C go of the colours when C is picked', () => {
    expect(toggleColour(['W', 'R'], ['W', 'R', 'C'])).toEqual(['C'])
    expect(toggleColour([], ['C'])).toEqual(['C'])
  })
  it('lets C go when a colour is picked next to it', () => {
    expect(toggleColour(['C'], ['C', 'G'])).toEqual(['G'])
  })
  it('leaves a list without C to itself, keeping the order picked in', () => {
    expect(toggleColour(['R', 'G'], ['R', 'G', 'B'])).toEqual(['R', 'G', 'B'])
    expect(toggleColour(['R', 'G'], ['R'])).toEqual(['R'])
    expect(toggleColour(['C'], [])).toEqual([])
  })
})

describe('spoilersSort', () => {
  it('sorts newest spoiled first when Spoilers is turned on and no sort is chosen', () => {
    expect(spoilersSort(true, false, '')).toEqual({ order: 'spoiled', dir: 'desc' })
  })
  it('leaves the sort alone when one is chosen or Spoilers was already on', () => {
    expect(spoilersSort(true, false, 'name')).toBeNull()
    expect(spoilersSort(true, true, '')).toBeNull()
    expect(spoilersSort(false, true, '')).toBeNull()
  })
})

describe('searchPress', () => {
  it('sends the trimmed words to the address', () => {
    expect(searchPress('  goblin  ', 'sol ring')).toBe('goblin')
  })
  it('sends nothing when the words are the ones already there', () => {
    expect(searchPress(' goblin ', 'goblin')).toBeNull()
  })
})
