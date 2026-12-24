import { typeOf, TYPES, type CardType } from '@/lib/deck-stats'
import { type Board, type CardView, type DeckCard } from '@/lib/decks'

/** One card of a pasted list, as the server resolved it. */
export interface CompareCard {
  quantity: number
  board: Board
  card: CardView
}
/** A line of the pasted list that was not read or not matched, with the reason. */
export interface CompareLine {
  text: string
  reason: string
}
/** What the compare endpoint answers: the pasted cards and the lines that could not join. */
export interface Comparison {
  cards: CompareCard[]
  misses: CompareLine[]
  unreadable: CompareLine[]
}

/** The card a pasted name meets in a list: the front face of a two-faced card, lower case, so
 * case and a printing never split one card into two. */
export const frontKey = (name: string) => {
  const cut = name.indexOf('//')
  return (cut === -1 ? name : name.slice(0, cut)).trim().toLowerCase()
}

/** A card counts in a compare: on the commander or main board, and not a token. */
export function counted(c: { board: Board; card: CardView }): boolean {
  return (
    (c.board === 'commander' || c.board === 'main') &&
    c.card.layout !== 'token' &&
    c.card.layout !== 'double_faced_token' &&
    !c.card.type_line.startsWith('Token')
  )
}

/** The pasted cards as deck cards, so deckStats reads them the way it reads a deck. The id is a
 * placeholder: a pasted card has no deck row of its own. */
export function pastedAsDeckCards(cards: CompareCard[]): DeckCard[] {
  return cards.map((c, i) => ({
    id: -(i + 1),
    board: c.board,
    quantity: c.quantity,
    category: null,
    position: i,
    card: c.card,
  }))
}

/** One name's counts on the two sides, and the card to link on each. */
export interface DiffEntry {
  key: string
  name: string
  you: number
  they: number
  youCard: CardView | null
  theyCard: CardView | null
}
/** The cards of one type: what only one side has, where the counts differ, and what both share. */
export interface TypeGroup {
  type: CardType
  shared: DiffEntry[]
  onlyYou: DiffEntry[]
  onlyThey: DiffEntry[]
  changed: DiffEntry[]
}
/** The whole comparison: the summary counts, and the differences grouped by card type. */
export interface CompareDiff {
  /** True when no card differs: every name both sides hold, with the same copies. */
  identical: boolean
  /** Names, not copies: how many cards fall in each group. */
  shared: number
  onlyYou: number
  onlyThey: number
  changed: number
  /** The types with anything to show, in the app's type order; each list sorted by mana value
   * then name. */
  groups: TypeGroup[]
}

interface SideCard {
  name: string
  quantity: number
  card: CardView
}
/** Names and copies per front key, copies of one name summed, the first spelling kept to show. */
function tally(cards: SideCard[]): Map<string, SideCard> {
  const out = new Map<string, SideCard>()
  for (const c of cards) {
    const key = frontKey(c.name)
    const seen = out.get(key)
    if (seen) seen.quantity += c.quantity
    else out.set(key, { ...c })
  }
  return out
}
/** The type a card groups under, the way the app groups a deck by type. */
const typeOfCard = (card: CardView): CardType =>
  typeOf({ id: 0, board: 'main', quantity: 0, category: null, position: 0, card })
/** Mana value first, then the name, so the two sides read in the same order. */
const byCmcThenName = (a: DiffEntry, b: DiffEntry) => {
  const av = (a.youCard ?? a.theyCard)?.cmc ?? 0
  const bv = (b.youCard ?? b.theyCard)?.cmc ?? 0
  return av - bv || a.name.localeCompare(b.name)
}

/** The diff of the deck against a pasted list, grouped by card type. Pure, so a test can reach
 * it without a server. Cards match by name, ignoring case and printing; a two-faced card matches
 * by its front name; copies of one name are summed; tokens never count. */
export function compareDecks(yours: DeckCard[], theirs: CompareCard[]): CompareDiff {
  const mine = tally(yours.filter(counted).map((c) => ({ name: c.card.name, quantity: c.quantity, card: c.card })))
  const theys = tally(theirs.filter(counted).map((c) => ({ name: c.card.name, quantity: c.quantity, card: c.card })))
  const entries: DiffEntry[] = []
  for (const key of new Set([...mine.keys(), ...theys.keys()])) {
    const a = mine.get(key)
    const b = theys.get(key)
    entries.push({
      key,
      name: (a ?? b)?.name ?? key,
      you: a?.quantity ?? 0,
      they: b?.quantity ?? 0,
      youCard: a?.card ?? null,
      theyCard: b?.card ?? null,
    })
  }
  const byType = new Map<CardType, DiffEntry[]>()
  for (const e of entries) {
    const type = typeOfCard((e.youCard ?? e.theyCard)!)
    const list = byType.get(type)
    if (list) list.push(e)
    else byType.set(type, [e])
  }
  const order: CardType[] = [...TYPES, 'Other']
  const groups: TypeGroup[] = []
  let shared = 0
  let onlyYou = 0
  let onlyThey = 0
  let changed = 0
  for (const type of order) {
    const list = byType.get(type)
    if (!list) continue
    const sorted = [...list].sort(byCmcThenName)
    const group: TypeGroup = {
      type,
      shared: sorted.filter((e) => e.you > 0 && e.they > 0 && e.you === e.they),
      onlyYou: sorted.filter((e) => e.they === 0),
      onlyThey: sorted.filter((e) => e.you === 0),
      changed: sorted.filter((e) => e.you > 0 && e.they > 0 && e.you !== e.they),
    }
    shared += group.shared.length
    onlyYou += group.onlyYou.length
    onlyThey += group.onlyThey.length
    changed += group.changed.length
    groups.push(group)
  }
  return { identical: onlyYou === 0 && onlyThey === 0 && changed === 0, shared, onlyYou, onlyThey, changed, groups }
}
