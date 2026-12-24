import { describe, expect, it } from 'vitest'

import type { CardView } from '@/lib/decks'
import { isNew, SPOILERS_HREF } from '@/lib/spoilers'

const spoiler = (first_seen: string) => ({ card: {} as CardView, first_seen })

describe('spoilers', () => {
  it('are all new before the first look, then only those seen after it', () => {
    expect(isNew(spoiler('1797400000'), null)).toBe(true)
    expect(isNew(spoiler('1797400000'), '1797300000')).toBe(true)
    expect(isNew(spoiler('1797400000'), '1797400000')).toBe(false)
    // Seconds compare as numbers, not as text.
    expect(isNew(spoiler('1000000000'), '999999999')).toBe(true)
  })

  it('open Search with the Spoilers chip, newest spoiled first', () => {
    const params = new URLSearchParams(SPOILERS_HREF.split('?')[1])
    expect(params.get('q')).toBe('date>today not:reprint')
    expect(params.get('order')).toBe('spoiled')
    expect(params.get('dir')).toBe('desc')
  })
})
