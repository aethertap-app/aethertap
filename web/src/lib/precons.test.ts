import { describe, expect, it } from 'vitest'

import { KINDS, countKind, findPrecons, type Precon } from '@/lib/precons'

const precon = (name: string, code: string, released: string, kind: string): Precon => ({
  file: `${name}_${code}`,
  name,
  code,
  released,
  kind,
})
const list = [
  precon('We Are the Borg', 'TRC', '2026-11-13', 'Commander Deck'),
  precon('Éowyn and the Riders', 'LTC', '2023-06-23', 'Commander Deck'),
  precon('Goblins', 'JMP', '2020-07-17', 'Jumpstart'),
  precon('Odd one', 'XYZ', '2020-01-01', 'Box Set'),
]
const kind = (label: string) => KINDS.find((k) => k.label === label)!
const names = (k: string, text: string) => findPrecons(list, kind(k), text).map((p) => p.name)

describe('precons', () => {
  it('counts each kind, and every deck under Every kind', () => {
    expect(countKind(list, kind('Commander decks'))).toBe(2)
    expect(countKind(list, kind('Event decks'))).toBe(0)
    expect(countKind(list, kind('Every kind'))).toBe(4)
  })

  it('finds every word typed in the name, the set or the year, in any order, accents aside', () => {
    expect(names('Commander decks', '')).toEqual(['We Are the Borg', 'Éowyn and the Riders'])
    expect(names('Commander decks', 'riders eowyn')).toEqual(['Éowyn and the Riders'])
    expect(names('Every kind', '2020 gob')).toEqual(['Goblins'])
    expect(names('Every kind', 'trc')).toEqual(['We Are the Borg'])
    expect(names('Jumpstart', 'borg')).toEqual([])
  })
})
