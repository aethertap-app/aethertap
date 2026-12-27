import { isLand, RARITIES, TYPES, type CardType } from '@/lib/deck-stats'
import type { CardView } from '@/lib/decks'

export const RESULT_COLOURS = ['W', 'U', 'B', 'R', 'G', 'C', 'M'] as const
type Colour = (typeof RESULT_COLOURS)[number]

export interface ResultStats {
  cards: number
  /** By colour; C is colourless, M multicoloured (also counted under each of its colours). */
  colours: Record<Colour, number>
  /** Non-land cards by mana value, 0 to 6 then 7 and up. */
  curve: number[]
  types: { type: CardType; count: number }[]
  rarities: Record<(typeof RARITIES)[number], number>
  /** USD, of the cards that have a price. */
  price: { cheapest: number; median: number; dearest: { name: string; price: number } } | null
}

/** What a page of search results holds, one count per card. */
export function resultStats(cards: CardView[]): ResultStats {
  const colours = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0, M: 0 }
  const curve = Array.from({ length: 8 }, () => 0)
  const types = new Map<CardType, number>()
  const rarities = { common: 0, uncommon: 0, rare: 0, mythic: 0, special: 0 }
  const prices: { name: string; price: number }[] = []
  for (const c of cards) {
    if (c.colors.length === 0) colours.C += 1
    if (c.colors.length > 1) colours.M += 1
    for (const k of c.colors) if (k in colours) colours[k as Colour] += 1
    const front = c.type_line.split('//')[0] ?? ''
    const type = TYPES.find((t) => front.includes(t)) ?? 'Other'
    types.set(type, (types.get(type) ?? 0) + 1)
    if (!isLand(c)) curve[Math.min(Math.floor(c.cmc), 7)]! += 1
    const rarity = (RARITIES as readonly string[]).includes(c.rarity) ? c.rarity : 'special'
    rarities[rarity as keyof typeof rarities] += 1
    const usd = Number(c.price_usd ?? 0)
    if (usd > 0) prices.push({ name: c.name, price: usd })
  }
  prices.sort((a, b) => a.price - b.price)
  const mid = prices.length / 2
  return {
    cards: cards.length,
    colours,
    curve,
    types: [...TYPES, 'Other' as const].map((type) => ({ type, count: types.get(type) ?? 0 })).filter((t) => t.count),
    rarities,
    price: prices.length
      ? {
          cheapest: prices[0]!.price,
          median:
            prices.length % 2 ? prices[Math.floor(mid)]!.price : (prices[mid - 1]!.price + prices[mid]!.price) / 2,
          dearest: prices.at(-1)!,
        }
      : null,
  }
}
