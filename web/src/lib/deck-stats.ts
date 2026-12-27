import type { Board, CardView, DeckCard } from '@/lib/decks'

/** The boards that make up the deck that is played; the maybeboard and tokens are beside it. */
const PLAYED: readonly Board[] = ['commander', 'main']

export const COLORS = [
  { key: 'W', label: 'White' },
  { key: 'U', label: 'Blue' },
  { key: 'B', label: 'Black' },
  { key: 'R', label: 'Red' },
  { key: 'G', label: 'Green' },
  { key: 'C', label: 'Colorless' },
] as const
type Color = (typeof COLORS)[number]['key']

export const RARITIES = ['common', 'uncommon', 'rare', 'mythic', 'special'] as const

/** Card types in the order a deck groups them; a card counts under its first match. */
export const TYPES = [
  'Creature',
  'Planeswalker',
  'Battle',
  'Instant',
  'Sorcery',
  'Artifact',
  'Enchantment',
  'Land',
] as const
export type CardType = (typeof TYPES)[number] | 'Other'

/** The front face's type line: the part a card is played as. */
function frontType(typeLine: string) {
  return typeLine.split('//')[0] ?? ''
}

export function typeOf(c: DeckCard): CardType {
  const front = frontType(c.card.type_line)
  return TYPES.find((t) => front.includes(t)) ?? 'Other'
}

/** Whether a card is a land whatever its first type: the type line holds Land for artifact lands,
 * Dryad Arbor and the rest, and the first type that fits is not always Land. The deck's statistics
 * and the search's share this rule. */
export const isLand = (c: CardView) => frontType(c.type_line).includes('Land')

/** One section of the Types grouping: the cards of a whole board, or the main deck's of one type. */
export interface TypeSection {
  title: string
  cards: DeckCard[]
  /** The board a drop on the section sends the cards to. */
  board: Board
}

/** The sections of the Types grouping, in the order a deck lists them: the commander's board in a
 * section of its own, then the main deck's cards by type, then the sideboard, tokens and
 * maybeboard. A section with no cards stays in the list: the read-only view leaves it out, the deck's
 * page keeps a board's own as a drop zone while a card is dragged. */
export function typeSections(cards: DeckCard[]): TypeSection[] {
  const main = cards.filter((c) => c.board === 'main')
  return [
    { title: 'Commander', board: 'commander', cards: cards.filter((c) => c.board === 'commander') },
    ...[...TYPES, 'Other' as const].map<TypeSection>((t) => ({
      title: t,
      board: 'main',
      cards: main.filter((c) => typeOf(c) === t),
    })),
    { title: 'Sideboard', board: 'side', cards: cards.filter((c) => c.board === 'side') },
    { title: 'Tokens', board: 'tokens', cards: cards.filter((c) => c.board === 'tokens') },
    { title: 'Maybeboard', board: 'maybe', cards: cards.filter((c) => c.board === 'maybe') },
  ]
}

/** Coloured symbols in a mana cost: `{2/W}` and `{W/P}` count a white, `{W/U}` one of each. */
export function pips(cost: string): Record<Color, number> {
  const out = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 }
  for (const symbol of cost.match(/\{[^}]+\}/g) ?? []) {
    for (const part of symbol.slice(1, -1).split('/')) if (part in out) out[part as Color] += 1
  }
  return out
}

/** Commander brackets by Game Changers alone: none allows 1 or 2, up to three is 3, more is 4. */
function bracket(gameChangers: number) {
  return gameChangers === 0 ? '1 to 2' : gameChangers <= 3 ? '3' : '4 or 5'
}

export interface Stats {
  boards: Record<Board, number>
  played: number
  /** Non-land cards by mana value, 0 to 6 then 7 and up. */
  curve: number[]
  averageValue: number
  colors: Record<Color, number>
  types: { type: CardType; count: number }[]
  price: number
  /** Coloured symbols in the costs, against the cards that make each colour. */
  pips: Record<Color, number>
  sources: Record<Color, number>
  gameChangers: string[]
  bracket: string
  rarities: Record<(typeof RARITIES)[number], number>
  /** The five dearest cards, with their share of the deck's price. */
  dearest: { name: string; price: number; share: number }[]
  lands: number
  creatures: number
  otherSpells: number
}

export function deckStats(cards: DeckCard[]): Stats {
  const boards: Record<Board, number> = { commander: 0, main: 0, side: 0, maybe: 0, tokens: 0 }
  const curve = Array.from({ length: 8 }, () => 0)
  const colors = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 }
  const symbols = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 }
  const sources = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 }
  const rarities = { common: 0, uncommon: 0, rare: 0, mythic: 0, special: 0 }
  const types = new Map<CardType, number>()
  const gameChangers: string[] = []
  const prices: { name: string; price: number }[] = []
  let valueSum = 0
  let nonLands = 0
  let price = 0
  let lands = 0
  let creatures = 0
  for (const c of cards) {
    boards[c.board] += c.quantity
    if (!PLAYED.includes(c.board)) continue
    const each = Number(c.card.price_usd ?? 0)
    price += each * c.quantity
    if (each > 0) prices.push({ name: c.card.name, price: each * c.quantity })
    const t = typeOf(c)
    types.set(t, (types.get(t) ?? 0) + c.quantity)
    const rarity = (RARITIES as readonly string[]).includes(c.card.rarity) ? c.card.rarity : 'special'
    rarities[rarity as keyof typeof rarities] += c.quantity
    if (c.card.game_changer) gameChangers.push(c.card.name)
    for (const color of c.card.produced_mana ?? []) if (color in sources) sources[color as Color] += c.quantity
    const cost = pips(c.card.mana_cost)
    for (const k of Object.keys(symbols) as Color[]) symbols[k] += cost[k] * c.quantity
    if (isLand(c.card)) {
      lands += c.quantity
      continue
    }
    if (frontType(c.card.type_line).includes('Creature')) creatures += c.quantity
    const bucket = Math.min(Math.floor(c.card.cmc), 7)
    curve[bucket] = (curve[bucket] ?? 0) + c.quantity
    valueSum += c.card.cmc * c.quantity
    nonLands += c.quantity
    if (c.card.colors.length === 0) colors.C += c.quantity
    for (const color of c.card.colors) {
      if (color in colors) colors[color as keyof typeof colors] += c.quantity
    }
  }
  return {
    boards,
    played: boards.commander + boards.main,
    curve,
    averageValue: nonLands ? valueSum / nonLands : 0,
    colors,
    types: [...TYPES, 'Other' as const]
      .map((type) => ({ type, count: types.get(type) ?? 0 }))
      .filter((t) => t.count > 0),
    price,
    pips: symbols,
    sources,
    gameChangers,
    bracket: bracket(gameChangers.length),
    rarities,
    dearest: prices
      .sort((a, b) => b.price - a.price)
      .slice(0, 5)
      .map((p) => ({ ...p, share: price ? p.price / price : 0 })),
    lands,
    creatures,
    otherSpells: nonLands - creatures,
  }
}
