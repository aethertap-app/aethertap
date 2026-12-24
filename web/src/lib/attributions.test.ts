import text from '../../../ATTRIBUTIONS.md?raw'
import { describe, expect, it } from 'vitest'

import { CREDITS } from '@/lib/attributions'

const rows = text.split('\n').filter((line) => line.startsWith('| ['))
const every = CREDITS.flatMap((group) => group.credits)

describe('the credits', () => {
  it('holds seven groups, none empty', () => {
    expect(CREDITS).toHaveLength(7)
    expect(CREDITS.every((group) => group.credits.length > 0)).toBe(true)
  })

  it('links every credit to https', () => {
    expect(every.every((credit) => credit.url.startsWith('https://'))).toBe(true)
  })

  it('carries the licence the list gives', () => {
    expect(every.find((credit) => credit.name === 'Scryfall')?.license).toBeNull()
    expect(every.find((credit) => credit.name === 'React')?.license).toBe('MIT')
  })

  it('counts as many credits as the list has table rows', () => {
    expect(every).toHaveLength(rows.length)
  })

  it('keeps the line between a heading and its table as the note', () => {
    expect(CREDITS[0]?.note).toBe('Where cards, art, combos and decks come from.')
    expect(CREDITS[1]?.note).toBeNull()
    expect(CREDITS.at(-1)?.note).toBe('Used to write Aethertap with AI.')
  })
})
