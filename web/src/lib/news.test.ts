import { describe, expect, it } from 'vitest'

import { countCards } from '@/lib/decklist'
import { cardQueries, cardSiteName, isWaiting, linkedCard, readDeckBlock, storyCards } from '@/lib/news'

const body = [
  'Play [Rocco](#card:Rocco%2C%20Street%20Chef) with [Sol Ring](#card:Sol%20Ring) and [sol ring](#card:sol%20ring).',
  '',
  '```cards',
  'Glaring Fleshraker',
  'Sol Ring',
  '```',
  '',
  '```deck',
  'Fire and Ice',
  'Commander',
  '1 Rocco, Street Chef',
  '',
  'Deck',
  '2 Forest',
  '```',
  '',
  '[A link](https://example.com)',
].join('\n')

describe('the cards a story names', () => {
  it('come from links and card blocks, once each, and never from a deck list', () => {
    expect(storyCards(body)).toEqual(['Rocco, Street Chef', 'Sol Ring', 'Glaring Fleshraker'])
  })

  it('a link that names no card, or a broken one, is not a card', () => {
    expect(linkedCard('https://example.com')).toBeNull()
    expect(linkedCard('#card:%E0%A4%A')).toBeNull()
    expect(linkedCard('#card:Fire%20%2F%2F%20Ice')).toBe('Fire // Ice')
  })
  it('a card site page names the card its address ends with', () => {
    expect(cardSiteName('https://scryfall.com/card/sld/243/lightning-helix')).toBe('lightning helix')
    expect(cardSiteName('https://www.cardkingdom.com/mtg/c13/sol-ring')).toBe('sol ring')
    expect(cardSiteName('https://edhrec.com/cards/counterspell')).toBe('counterspell')
    expect(cardSiteName('https://edhrec.com/articles/some-article')).toBeNull()
    expect(cardSiteName('https://scryfall.com/search?q=helix')).toBeNull()
    expect(cardSiteName('https://example.com/card/c13/45/sol-ring')).toBeNull()
    expect(cardSiteName('example.com/cards/counterspell')).toBeNull()
    expect(cardSiteName('not a url at all')).toBeNull()
    expect(cardSiteName(null)).toBeNull()
    expect(cardSiteName(undefined)).toBeNull()
  })
  it('a story link to a card page is asked for as a card, once each', () => {
    const linked = [
      'Play [Lightning Helix](https://scryfall.com/card/sld/243/lightning-helix) and',
      '[Sol Ring](https://www.cardkingdom.com/mtg/c13/sol-ring), again',
      '[Lightning Helix](https://scryfall.com/card/sld/243/lightning-helix), but read',
      '[the article](https://edhrec.com/articles/some-article) first.',
    ].join('\n')
    expect(storyCards(linked)).toEqual(['lightning helix', 'sol ring'])
  })

  it('are asked for in searches short enough for Scryfall, none lost', () => {
    const names = Array.from({ length: 120 }, (_, i) => `A Card With Quite A Long Name ${i}`)
    const queries = cardQueries(names)
    expect(queries.length).toBeGreaterThan(1)
    expect(queries.every((q) => q.length <= 500)).toBe(true)
    expect(queries.join(' or ').split(' or ')).toHaveLength(120)
    expect(cardQueries([])).toEqual([])
  })

  it('wait only while a search that asks for them is out', () => {
    const [query = ''] = cardQueries(['Sol Ring', 'Kongming, "Sleeping Dragon"'])
    expect(isWaiting('sol ring', [query])).toBe(true)
    expect(isWaiting('Kongming, "Sleeping Dragon"', [query])).toBe(true)
    expect(isWaiting('Ring', [query])).toBe(false)
    expect(isWaiting('Sol Ring', [])).toBe(false)
  })

  it('cannot break out of the quotes of a search', () => {
    expect(cardQueries(['Kongming, "Sleeping Dragon"'])).toEqual(['!"Kongming, Sleeping Dragon"'])
  })
})

it('a deck block gives its name and a list Import counts', () => {
  const deck = readDeckBlock('Fire and Ice\nCommander\n1 Rocco, Street Chef\n\nDeck\n2 Forest\n')
  expect(deck.name).toBe('Fire and Ice')
  expect(countCards(deck.list)).toBe(3)
})
