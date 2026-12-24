import { describe, expect, it } from 'vitest'

import { findCardByName } from '@/lib/find-card-by-name'
import { card } from '@/lib/test-fixtures'

const solRing = card({ name: 'Sol Ring' })
const fireIce = card({ name: 'Fire // Ice' })
const cards = [solRing, fireIce]

describe('findCardByName', () => {
  it('finds a card by exact name', () => {
    expect(findCardByName(cards, 'Sol Ring')).toBe(solRing)
  })

  it('matches case-insensitively', () => {
    expect(findCardByName(cards, 'sol ring')).toBe(solRing)
    expect(findCardByName(cards, 'SOL RING')).toBe(solRing)
  })

  it('returns undefined when no card has the name', () => {
    expect(findCardByName(cards, 'Mox Jet')).toBeUndefined()
    expect(findCardByName([], 'Sol Ring')).toBeUndefined()
  })

  it('matches the full name, not a face', () => {
    expect(findCardByName(cards, 'Fire // Ice')).toBe(fireIce)
    expect(findCardByName(cards, 'Fire')).toBeUndefined()
  })
})
