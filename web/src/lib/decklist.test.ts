import { describe, expect, it } from 'vitest'

import { countCards } from '@/lib/decklist'

describe('countCards', () => {
  it('adds the quantities, one for a bare name', () => {
    expect(countCards('Commander\n1 Krenko, Mob Boss\n\nDeck\n1x Sol Ring (C19) 221\n4 Lightning Bolt\nMountain')).toBe(
      7,
    )
  })

  it('skips comments and headers', () => {
    expect(countCards('// Sideboard\n# note\nSideboard:\n2 Negate')).toBe(2)
  })

  it('counts nothing for an empty list', () => {
    expect(countCards('  \n\n')).toBe(0)
  })
})
