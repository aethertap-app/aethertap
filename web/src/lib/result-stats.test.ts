import { describe, expect, it } from 'vitest'

import { resultStats } from '@/lib/result-stats'
import { card } from '@/lib/test-fixtures'

describe('resultStats', () => {
  const cards = [
    card({ name: 'Bolt', colors: ['R'], type_line: 'Instant', cmc: 1, rarity: 'common', price_usd: '0.50' }),
    card({
      name: 'Rakdos',
      colors: ['B', 'R'],
      type_line: 'Legendary Creature',
      cmc: 8,
      rarity: 'mythic',
      price_usd: '4',
    }),
    card({ name: 'Ring', colors: [], type_line: 'Artifact', cmc: 1, rarity: 'uncommon', price_usd: '2' }),
    card({ name: 'Swamp', colors: [], type_line: 'Basic Land', cmc: 0, rarity: 'common', price_usd: null }),
  ]
  const s = resultStats(cards)

  it('counts colours, with multicoloured cards under each colour too', () => {
    expect(s.colours).toEqual({ W: 0, U: 0, B: 1, R: 2, G: 0, C: 2, M: 1 })
  })

  it('leaves lands out of the curve and caps it at 7', () => {
    expect(s.curve).toEqual([0, 2, 0, 0, 0, 0, 0, 1])
  })

  it('leaves lands out of the curve whatever their first type', () => {
    // A Land Creature and an Artifact Land count as lands, not as the first type that fits.
    const lands = [
      card({ name: 'Arbor', type_line: 'Land Creature', cmc: 0 }),
      card({ name: 'Tomb', type_line: 'Artifact Land', cmc: 0 }),
    ]
    expect(resultStats([...cards, ...lands]).curve).toEqual([0, 2, 0, 0, 0, 0, 0, 1])
  })

  it('counts types and rarities', () => {
    expect(s.types).toEqual([
      { type: 'Creature', count: 1 },
      { type: 'Instant', count: 1 },
      { type: 'Artifact', count: 1 },
      { type: 'Land', count: 1 },
    ])
    expect(s.rarities).toMatchObject({ common: 2, uncommon: 1, mythic: 1 })
  })

  it('prices only the cards that have one', () => {
    expect(s.price).toEqual({ cheapest: 0.5, median: 2, dearest: { name: 'Rakdos', price: 4 } })
    expect(resultStats([]).price).toBeNull()
  })
})
