import { afterEach, describe, expect, it, vi } from 'vitest'

import { queryClient } from '@/lib/api'
import type { CardView } from '@/lib/decks'
import { SPOILERS_KEY, isNew, markSpoilersSeen, SPOILERS_HREF, type Spoilers } from '@/lib/spoilers'

const spoiler = (first_seen: string) => ({ card: {} as CardView, first_seen })

afterEach(() => {
  vi.unstubAllGlobals()
  queryClient.clear()
})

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

describe('marking the spoilers seen', () => {
  const kept = (seen_at: string | null): Spoilers => ({ cards: [spoiler('1797400000')], seen_at })

  it('tells the server and writes the moment into the kept answer', async () => {
    const sent: { path: string; method: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: unknown, init?: { method?: string }) => {
        sent.push({ path: String(path), method: String(init?.method) })
        return new Response(null, { status: 204 })
      }),
    )
    queryClient.setQueryData(SPOILERS_KEY, kept('1797300000'))

    await markSpoilersSeen()

    expect(sent).toEqual([{ path: '/api/spoilers/seen', method: 'POST' }])
    const after = queryClient.getQueryData<Spoilers>(SPOILERS_KEY)
    // The kept answer says the look happened, at this moment: a way back within the kept minutes
    // reads it, and the cards of this look are not New again.
    expect(Number(after?.seen_at)).toBeGreaterThan(Number('1797300000'))
    expect(Math.abs(Number(after?.seen_at) - Date.now() / 1000)).toBeLessThan(60)
    expect(after?.cards).toEqual(kept('1797300000').cards)
  })

  it('leaves the kept answer alone when there is none', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }))
    queryClient.removeQueries({ queryKey: SPOILERS_KEY })

    await markSpoilersSeen()

    expect(queryClient.getQueryData(SPOILERS_KEY)).toBeUndefined()
  })
})
