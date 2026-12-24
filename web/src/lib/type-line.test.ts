import { describe, expect, it } from 'vitest'

import { typePieces } from '@/lib/type-line'

describe('typePieces', () => {
  it('links the types as one and each subtype alone', () => {
    expect(typePieces('Legendary Creature \u2014 Phyrexian Dragon')).toEqual([
      { text: 'Legendary Creature', query: 't:legendary t:creature' },
      ' \u2014 ',
      { text: 'Phyrexian', query: 't:phyrexian' },
      ' ',
      { text: 'Dragon', query: 't:dragon' },
    ])
  })

  it('keeps both faces of a two-faced card', () => {
    expect(typePieces('Instant // Sorcery')).toEqual([
      { text: 'Instant', query: 't:instant' },
      ' // ',
      { text: 'Sorcery', query: 't:sorcery' },
    ])
  })
})
