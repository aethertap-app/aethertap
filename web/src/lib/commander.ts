import type { CardView, DeckCard } from '@/lib/decks'

/** How many copies a card may have: the default, or what its own text allows. */
export function allowed(card: DeckCard['card'], max = 1) {
  if (card.type_line.startsWith('Basic')) return Infinity
  const text = card.oracle_text.toLowerCase()
  if (text.includes('a deck can have any number of cards named')) return Infinity
  const upTo = /a deck can have up to (\w+) cards named/.exec(text)?.[1]
  const words: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 }
  return upTo ? (words[upTo] ?? max) : max
}

/**
 * Whether a card may lead a Commander deck on its own: a legendary creature, a legendary
 * Vehicle or Spacecraft with power and toughness, a card whose text says it can be your
 * commander, or Grist, the Hunger Tide.
 */
export function canLead(c: CardView) {
  if (c.name === 'Grist, the Hunger Tide') return true
  if (c.oracle_text.toLowerCase().includes('can be your commander')) return true
  const front = c.type_line.split('//')[0] ?? ''
  if (!front.includes('Legendary')) return false
  if (front.includes('Creature')) return true
  return (front.includes('Vehicle') || front.includes('Spacecraft')) && c.power !== null && c.toughness !== null
}

/** A card's keywords and oracle text, lower cased, as one list of phrases to search. */
function said(c: CardView) {
  return [...c.keywords.map((k) => k.toLowerCase()), c.oracle_text.toLowerCase()]
}

/** Whether a card's keywords or text carry a phrase, the way Scryfall writes them. */
function says(c: CardView, phrase: string) {
  return said(c).some((s) => s.includes(phrase))
}

/** The partner kind a card's oracle text states: plain, "with" a named card, or a named variant.
 * Scryfall writes each as its own oracle text line, "Partner", "Partner with <name>" or
 * "Partner" followed by an em dash and a variant name, with reminder text in parentheses after
 * it; the name runs to the parentheses or the end of the line. */
function partnerKind(c: CardView) {
  for (const raw of c.oracle_text.split('\n')) {
    const m = /^partner(?:\s*[\u2014-]\s*(.+?)|\swith\s+(.+?))?\s*(?:\(|$)/.exec(raw.trim().toLowerCase())
    if (!m) continue
    if (m[1]) return { kind: 'variant' as const, name: m[1].trim() }
    if (m[2]) return { kind: 'with' as const, name: m[2].trim() }
    return { kind: 'plain' as const }
  }
  return null
}

/** A legendary Background enchantment, the other half of Choose a Background. */
function isBackground(c: CardView) {
  const front = c.type_line.split('//')[0] ?? ''
  return front.includes('Legendary') && front.includes('Enchantment') && front.includes('Background')
}

/** A legendary creature of types exactly Time Lord Doctor, the other half of Doctor's companion. */
function isTimeLordDoctor(c: CardView) {
  const front = (c.type_line.split('//')[0] ?? '').trim().toLowerCase()
  return front === 'legendary creature \u2014 time lord doctor'
}

/** Whether two commanders form one valid pair. */
function paired(a: CardView, b: CardView) {
  const ka = partnerKind(a)
  const kb = partnerKind(b)
  if (ka && kb) {
    // Both plain, each naming the other "with", or both carrying the same variant; kinds never
    // mix.
    if (ka.kind === 'plain' && kb.kind === 'plain') return true
    if (
      ka.kind === 'with' &&
      kb.kind === 'with' &&
      ka.name === b.name.toLowerCase() &&
      kb.name === a.name.toLowerCase()
    )
      return true
    if (ka.kind === 'variant' && kb.kind === 'variant' && ka.name === kb.name) return true
  }
  // Choose a Background with a legendary Background, and Doctor's companion with a Time Lord
  // Doctor, in either order; a card can carry a partner kind beside these, and either counts.
  if ((says(a, 'choose a background') && isBackground(b)) || (says(b, 'choose a background') && isBackground(a)))
    return true
  if ((says(a, "doctor's companion") && isTimeLordDoctor(b)) || (says(b, "doctor's companion") && isTimeLordDoctor(a)))
    return true
  return false
}

/**
 * What breaks Commander's rules in a deck, as short lines; none when it follows them. Counts the
 * commander and mainboard only.
 */
export function commanderProblems(cards: DeckCard[]): string[] {
  const played = cards.filter((c) => c.board === 'commander' || c.board === 'main')
  const commanders = played.filter((c) => c.board === 'commander')
  const problems: string[] = []

  const total = played.reduce((n, c) => n + c.quantity, 0)
  if (total !== 100) problems.push(`${total} cards, not 100`)
  if (commanders.length === 0) problems.push('No commander')
  if (commanders.length >= 3) problems.push(`${commanders.length} commanders, not 1 or 2`)
  else if (commanders.length === 2) {
    const [a, b] = commanders.map((c) => c.card)
    if (a && b && !paired(a, b)) problems.push('The two commanders are not a valid pair')
  } else if (commanders.length === 1 && !canLead(commanders[0]!.card)) {
    problems.push(`${commanders[0]!.card.name} cannot be your commander`)
  }

  const copies = new Map<string, { card: DeckCard['card']; n: number }>()
  for (const c of played) {
    const seen = copies.get(c.card.name)
    copies.set(c.card.name, { card: c.card, n: (seen?.n ?? 0) + c.quantity })
  }
  for (const [name, { card, n }] of copies) if (n > allowed(card)) problems.push(`${n} copies of ${name}`)

  if (commanders.length) {
    const identity = new Set(commanders.flatMap((c) => c.card.color_identity))
    for (const c of played)
      if (c.card.color_identity.some((x) => !identity.has(x))) problems.push(`${c.card.name} is outside the colours`)
  }

  for (const c of played) {
    const legal = c.card.legalities?.commander
    if (legal === 'banned') problems.push(`${c.card.name} is banned`)
    else if (legal === 'not_legal') problems.push(`${c.card.name} is not legal`)
  }
  return problems
}

/**
 * What breaks Standard's rules in a deck, as short lines; none when it follows them. At least 60
 * cards on the commander and main boards, at most 15 on the side; the copies and the legality
 * reach over all three boards, and the maybeboard and the tokens never count.
 */
export function standardProblems(cards: DeckCard[]): string[] {
  const played = cards.filter((c) => c.board === 'commander' || c.board === 'main' || c.board === 'side')
  const problems: string[] = []

  if (played.some((c) => c.board === 'commander')) problems.push('Standard has no commander board')
  const total = cards.filter((c) => c.board === 'commander' || c.board === 'main').reduce((n, c) => n + c.quantity, 0)
  if (total < 60) problems.push(`${total} cards, fewer than 60`)
  const side = played.filter((c) => c.board === 'side').reduce((n, c) => n + c.quantity, 0)
  if (side > 15) problems.push(`${side} sideboard cards, more than 15`)

  const copies = new Map<string, { card: DeckCard['card']; n: number }>()
  for (const c of played) {
    const seen = copies.get(c.card.name)
    copies.set(c.card.name, { card: c.card, n: (seen?.n ?? 0) + c.quantity })
  }
  for (const [name, { card, n }] of copies) if (n > allowed(card, 4)) problems.push(`${n} copies of ${name}`)

  for (const c of played) {
    const legal = c.card.legalities?.standard
    if (legal === 'banned') problems.push(`${c.card.name} is banned`)
    else if (legal === 'not_legal') problems.push(`${c.card.name} is not legal`)
  }
  return problems
}
