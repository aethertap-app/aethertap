import { QueryObserver } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError, api, queryClient } from '@/lib/api'
import {
  addLine,
  applyToCards,
  applyToDecks,
  deckChangeOptions,
  deckKey,
  importList,
  mpcImage,
  refreshDeck,
  shownDecks,
  deckTags,
  type Deck,
  type DeckSummary,
} from '@/lib/decks'
import { card, deckCard } from '@/lib/test-fixtures'

/** The calls `api` made, so a test can name what was sent. */
const sent: { path: string; method: string }[] = []

/** Answers every request, failing the ones for these cards. */
function answered(failFor: number[] = []) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: unknown, init?: { method?: string }) => {
      const url = String(path)
      sent.push({ path: url, method: init?.method ?? 'GET' })
      const failed = failFor.some((id) => url.endsWith(`/cards/${id}`))
      return {
        ok: !failed,
        status: failed ? 400 : 200,
        json: async () => ({ error: failed ? 'No' : undefined }),
      }
    }),
  )
}

function deckWith(cards: ReturnType<typeof deckCard>[]): Deck {
  return {
    id: 7,
    name: 'Test',
    author: 'admin',
    format: 'commander',
    updated_at: 0,
    cards,
    misses: [],
    cover: null,
    tags: [],
    mine: true,
  }
}

/** A view of the deck, kept fresh so it does not read it until a test says so. */
function watching(saved: Deck) {
  const observer = new QueryObserver(queryClient, {
    queryKey: deckKey(saved.id),
    queryFn: () => api<Deck>(`/api/decks/${saved.id}`),
    initialData: saved,
    staleTime: Infinity,
  })
  return observer.subscribe(() => {})
}

afterEach(() => {
  sent.length = 0
  vi.unstubAllGlobals()
})

describe('mpcImage', () => {
  it('builds the scan address with the picture ending', () => {
    const art = { id: 'abc', name: 'n', dpi: 600, source: 's' }
    expect(mpcImage(art)).toBe('/img/mpc/abc.jpg?w=400')
    expect(mpcImage(art, 1200)).toBe('/img/mpc/abc.jpg?w=1200')
  })
})

describe('addLine', () => {
  it('adds the card by its name, and a token by its set and number', () => {
    expect(addLine(card({ name: 'Sol Ring' }), 'Mainboard')).toBe('Mainboard\n1 Sol Ring')
    const goblin = card({ name: 'Goblin', type_line: 'Token \u2014 Goblin', set: 'tst', collector_number: '7' })
    expect(addLine(goblin, 'Tokens')).toBe('Tokens\n1 Goblin (tst) 7')
  })
})

describe('applyToCards', () => {
  it('moves each card once and leaves cards already on that board alone', async () => {
    const sol = deckCard({ name: 'Sol Ring' })
    const birds = deckCard({ name: 'Birds' })
    const onSide = deckCard({ name: 'Already' }, 1, 'side')
    const cards = [sol, birds, onSide]
    answered()

    const { done, failed } = await applyToCards(deckWith(cards), cards, { board: 'side' })

    expect(sent).toEqual([
      { path: `/api/decks/7/cards/${sol.id}`, method: 'PATCH' },
      { path: `/api/decks/7/cards/${birds.id}`, method: 'PATCH' },
    ])
    expect(done).toEqual(['Sol Ring', 'Birds'])
    expect(failed).toEqual([])
  })

  it('sends every deletion and names the ones that failed', async () => {
    const keeper = deckCard({ name: 'Keeper' })
    const banned = deckCard({ name: 'Banned' })
    const token = deckCard({ name: 'Token' })
    const cards = [keeper, banned, token]
    answered([banned.id])

    const { done, failed } = await applyToCards(deckWith(cards), cards, { remove: true })

    expect(sent.map((s) => s.method)).toEqual(['DELETE', 'DELETE', 'DELETE'])
    expect(done).toEqual(['Keeper', 'Token'])
    expect(failed).toEqual(['Banned'])
  })
})

describe('shownDecks', () => {
  const deck = (id: number, format: string | null, updated_at: number): DeckSummary => ({
    id,
    name: `Deck ${id}`,
    author: 'admin',
    format,
    updated_at,
    cards: 0,
    cover: null,
    tags: [],
  })

  it('shows every deck under All, the chosen format under its own filter', () => {
    const decks = [deck(1, 'commander', 10), deck(2, 'standard', 20), deck(3, null, 5)]
    expect(shownDecks(decks, 'all', 'newest').map((d) => d.id)).toEqual([2, 1, 3])
    expect(shownDecks(decks, 'commander', 'newest').map((d) => d.id)).toEqual([1])
    expect(shownDecks(decks, 'standard', 'newest').map((d) => d.id)).toEqual([2])
  })

  it('sorts by the last change, newest or oldest as asked', () => {
    const decks = [deck(1, 'commander', 10), deck(2, 'commander', 30), deck(3, 'commander', 20)]
    expect(shownDecks(decks, 'all', 'newest').map((d) => d.id)).toEqual([2, 3, 1])
    expect(shownDecks(decks, 'all', 'oldest').map((d) => d.id)).toEqual([1, 3, 2])
  })

  it('keeps a steady order at equal moments, by id, and never changes the list', () => {
    const decks = [deck(3, 'commander', 10), deck(1, 'commander', 10), deck(2, 'commander', 10)]
    const asked = decks.map((d) => d.id)
    expect(shownDecks(decks, 'all', 'newest').map((d) => d.id)).toEqual([1, 2, 3])
    expect(shownDecks(decks, 'all', 'oldest').map((d) => d.id)).toEqual([1, 2, 3])
    expect(decks.map((d) => d.id)).toEqual(asked)
  })

  it('keeps only the decks wearing every tag that is on, whatever the capitals', () => {
    const wearing = (id: number, tags: string[]) => ({ ...deck(id, 'commander', id), tags })
    const decks = [wearing(1, ['Tokens']), wearing(2, ['tokens', 'Casual']), wearing(3, [])]
    expect(shownDecks(decks, 'all', 'newest', ['Tokens']).map((d) => d.id)).toEqual([2, 1])
    expect(shownDecks(decks, 'all', 'newest', ['Tokens', 'Casual']).map((d) => d.id)).toEqual([2])
    expect(deckTags(decks)).toEqual(['Casual', 'Tokens'])
  })
})

describe('applyToDecks', () => {
  it('goes on after a refusal and names the deck that refused', async () => {
    const asked: number[] = []
    const failed = await applyToDecks(
      [
        { id: 1, name: 'Goblins' },
        { id: 2, name: 'Infect' },
        { id: 3, name: 'Lands' },
      ],
      async ({ id }) => {
        asked.push(id)
        if (id === 2) throw new Error('no')
      },
    )
    expect(asked).toEqual([1, 2, 3])
    expect(failed).toEqual(['Infect'])
  })
})

describe('importList', () => {
  const serve = (importOk: boolean) => {
    const sent: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: unknown, init?: { method?: string; body?: unknown }) => {
        sent.push(`${init?.method} ${String(path)} ${String(init?.body ?? '')}`.trim())
        const refused = String(path).endsWith('/import') && !importOk
        return {
          ok: !refused,
          status: refused ? 422 : 200,
          json: async () => (refused ? { error: 'too long' } : { id: 7, name: 'Goblins', cards: [], misses: [] }),
        }
      }),
    )
    return sent
  }

  it('makes the deck with its format, then puts the list in it', async () => {
    const sent = serve(true)
    expect((await importList('Goblins', 'commander', '1 Sol Ring')).id).toBe(7)
    expect(sent).toEqual([
      'POST /api/decks {"name":"Goblins","format":"commander"}',
      'POST /api/decks/7/import {"text":"1 Sol Ring"}',
    ])
  })

  it('leaves no empty deck behind when the list is refused', async () => {
    const sent = serve(false)
    await expect(importList('Goblins', 'none', 'x')).rejects.toThrow()
    expect(sent[0]).toBe('POST /api/decks {"name":"Goblins"}')
    expect(sent.at(-1)).toBe('DELETE /api/decks/7')
  })
})

describe('deckChangeOptions', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    queryClient.clear()
  })

  const guess = (deck: Deck, input: string): Deck => ({ ...deck, name: input })

  it('a refusal alone puts the deck back as it was', async () => {
    queryClient.clear()
    const saved = deckWith([])
    const stop = watching(saved)
    const send = async () => {
      throw new ApiError(400, 'No')
    }
    const change = queryClient.getMutationCache().build(queryClient, deckChangeOptions(saved.id, send, guess))
    await change.execute('x').catch(() => {})
    expect(queryClient.getQueryData<Deck>(deckKey(saved.id))).toEqual(saved)
    stop()
  })

  it('a refusal while newer changes are on their way does not overwrite them: the deck is read again after the last', async () => {
    queryClient.clear()
    const saved = deckWith([])
    let openFirst: () => void = () => {}
    let openSecond: () => void = () => {}
    const firstGate = new Promise<void>((r) => (openFirst = r))
    const secondGate = new Promise<void>((r) => (openSecond = r))
    const firstSend = async () => {
      await firstGate
      throw new ApiError(400, 'No')
    }
    const secondSend = async () => {
      await secondGate
      return { ...deckWith([]), name: 'server' }
    }
    const reread = { ...deckWith([]), name: 'reread' }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: unknown) => {
        expect(String(path)).toBe('/api/decks/7')
        return { ok: true, status: 200, json: async () => reread }
      }),
    )
    const stop = watching(saved)
    const options1 = deckChangeOptions(saved.id, firstSend, guess)
    const options2 = deckChangeOptions(saved.id, secondSend, guess)
    const first = queryClient.getMutationCache().build(queryClient, options1)
    const second = queryClient.getMutationCache().build(queryClient, options2)
    const one = first.execute('first').catch(() => {})
    const two = second.execute('second').catch(() => {})
    await vi.waitFor(() => expect(queryClient.isMutating()).toBe(2))
    // The first is refused while the second is still on its way: the newer guess stays on screen.
    openFirst()
    await one
    expect(queryClient.getQueryData<Deck>(deckKey(saved.id))?.name).toBe('second')
    // The last change ends with the server's answer, and then the deck is read from the server once.
    openSecond()
    await two
    await vi.waitFor(() => expect(queryClient.getQueryData<Deck>(deckKey(saved.id))?.name).toBe('reread'))
    stop()
  })

  it("keeps the answer while a save without the deck's name runs", async () => {
    queryClient.clear()
    const saved = deckWith([])
    const stop = watching(saved)
    let openUnrelated: () => void = () => {}
    const gate = new Promise<void>((r) => (openUnrelated = r))
    // A save of another kind, such as an export or the Combos window's own button: it carries no
    // mutation key, and must not hold back this deck's answer.
    const unrelated = queryClient.getMutationCache().build(queryClient, {
      mutationFn: async () => {
        await gate
        return null
      },
    })
    const run = unrelated.execute(undefined).catch(() => {})
    await vi.waitFor(() => expect(queryClient.isMutating()).toBe(1))
    const send = async () => ({ ...deckWith([]), name: 'server' })
    const change = queryClient.getMutationCache().build(queryClient, deckChangeOptions(saved.id, send))
    await change.execute('x')
    expect(queryClient.getQueryData<Deck>(deckKey(saved.id))?.name).toBe('server')
    openUnrelated()
    await run
    stop()
  })
})

describe('refreshDeck', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    queryClient.clear()
  })

  /** Answers the refresh with the given deck, a 204 or an error. */
  function serving(answer: 'deck' | 204 | 500, name = 'Up to date') {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        if (answer === 500) return { ok: false, status: 500, json: async () => ({ error: 'Scryfall is away' }) }
        if (answer === 204) return { ok: true, status: 204 }
        return { ok: true, status: 200, json: async () => ({ ...deckWith([]), name }) }
      }),
    )
  }

  it('puts the answered deck in place when nothing of it is on its way', async () => {
    queryClient.clear()
    queryClient.setQueryData(deckKey(7), deckWith([]))
    serving('deck')
    await refreshDeck(7)
    expect(queryClient.getQueryData<Deck>(deckKey(7))?.name).toBe('Up to date')
  })

  it('reads the deck again when the answer arrives during a change of it', async () => {
    queryClient.clear()
    const saved = deckWith([])
    let openChange: () => void = () => {}
    const gate = new Promise<void>((r) => (openChange = r))
    const changeSend = async () => {
      await gate
      throw new ApiError(400, 'No')
    }
    const reread = { ...deckWith([]), name: 'reread' }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: unknown) => {
        if (String(path).endsWith('/refresh'))
          return { ok: true, status: 200, json: async () => ({ ...deckWith([]), name: 'stale' }) }
        return { ok: true, status: 200, json: async () => reread }
      }),
    )
    const stop = watching(saved)
    const change = queryClient.getMutationCache().build(queryClient, deckChangeOptions(saved.id, changeSend))
    const run = change.execute('x').catch(() => {})
    await vi.waitFor(() => expect(queryClient.isMutating()).toBe(1))
    await refreshDeck(7)
    // The change is on its way: the answered deck does not take the place of the one shown.
    expect(queryClient.getQueryData<Deck>(deckKey(7))?.name).toBe('Test')
    // The change ends, and then the deck is read from the server once.
    openChange()
    await run
    await vi.waitFor(() => expect(queryClient.getQueryData<Deck>(deckKey(7))?.name).toBe('reread'))
    stop()
  })

  it('says nothing on a 204 or an error, and leaves the deck alone', async () => {
    queryClient.clear()
    const saved = deckWith([])
    queryClient.setQueryData(deckKey(7), saved)
    serving(204)
    await expect(refreshDeck(7)).resolves.toBeUndefined()
    expect(queryClient.getQueryData<Deck>(deckKey(7))).toEqual(saved)
    serving(500)
    await expect(refreshDeck(7)).resolves.toBeUndefined()
    expect(queryClient.getQueryData<Deck>(deckKey(7))).toEqual(saved)
  })
})
