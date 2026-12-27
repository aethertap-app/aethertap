/** Splitting free text into plain pieces and known card names, for linking names in prose. */
import type { CardView } from '@/lib/decks'

/** One piece of text: plain, or a known card with the name exactly as it was written. */
export type CardTextPiece = { kind: 'text'; text: string } | { kind: 'card'; text: string; card: CardView }

/** The card a name means: its full name, or one of its faces; `name` matches case-insensitively. */
export function findCard(cards: Record<string, CardView>, name: string): CardView | undefined {
  const key = name.toLowerCase()
  return cards[key] ?? Object.values(cards).find((c) => c.name.toLowerCase().split(' // ').includes(key))
}

/** A word character; a name must not sit inside a longer word. */
function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /\w/.test(ch)
}

/** The sorted list of every name a set of cards answers to, built once per set of cards: the Combos
 * window splits thousands of pieces of text against the same names. */
const namesOf = new WeakMap<Record<string, CardView>, { name: string; lower: string; card: CardView }[]>()

/** Every name a card answers to, full name and each face, lowercased, longest first. */
function candidateNames(cards: Record<string, CardView>): { name: string; lower: string; card: CardView }[] {
  const built = namesOf.get(cards)
  if (built) return built
  const seen = new Set<string>()
  const out: { name: string; lower: string; card: CardView }[] = []
  const add = (name: string, card: CardView) => {
    const lower = name.toLowerCase()
    if (!name || seen.has(lower)) return
    seen.add(lower)
    out.push({ name, lower, card })
  }
  for (const card of Object.values(cards)) {
    add(card.name, card)
    for (const face of card.name.split(' // ')) add(face, card)
  }
  // Longest first, so a name inside a longer name never shadows it.
  out.sort((a, b) => b.name.length - a.name.length)
  namesOf.set(cards, out)
  return out
}

/**
 * Split `text` into plain pieces and known card names. Match whole names only (not inside a longer
 * word), case-insensitive, longest name first; the name is kept exactly as written. `cards` is keyed
 * by lowercase name; a double faced card is also found by each face name.
 */
export function splitCardText(text: string, cards: Record<string, CardView>): CardTextPiece[] {
  const candidates = candidateNames(cards)
  const pieces: CardTextPiece[] = []
  // The text lowercased once: every name compares with startsWith instead of a new slice each.
  const lower = text.toLowerCase()
  let plain = ''
  let i = 0
  while (i < text.length) {
    const match =
      !isWordChar(text[i - 1]) &&
      candidates.find((c) => lower.startsWith(c.lower, i) && !isWordChar(text[i + c.name.length]))
    if (match) {
      if (plain) {
        pieces.push({ kind: 'text', text: plain })
        plain = ''
      }
      pieces.push({ kind: 'card', text: text.slice(i, i + match.name.length), card: match.card })
      i += match.name.length
    } else {
      plain += text[i]
      i += 1
    }
  }
  if (plain) pieces.push({ kind: 'text', text: plain })
  return pieces
}
