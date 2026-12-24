/** A piece of a type line: plain text, or words that search for themselves. */
export type TypePiece = string | { text: string; query: string }

/**
 * A type line in pieces that link to a search: "Legendary Creature" as one, then each subtype.
 * Faces stay split by " // ".
 * shortcut: subtypes split on spaces, so a two-word one such as "Time Lord" links each word;
 * upgrade if that matters.
 */
export function typePieces(line: string): TypePiece[] {
  const pieces: TypePiece[] = []
  line.split(' // ').forEach((face, f) => {
    if (f) pieces.push(' // ')
    const [main = '', subs] = face.split(' \u2014 ')
    const words = main.trim().split(/\s+/).filter(Boolean)
    if (words.length) pieces.push({ text: main.trim(), query: words.map((w) => `t:${w.toLowerCase()}`).join(' ') })
    if (subs) {
      pieces.push(' \u2014 ')
      subs
        .trim()
        .split(/\s+/)
        .forEach((s, i) => {
          if (i) pieces.push(' ')
          pieces.push({ text: s, query: `t:${s.toLowerCase()}` })
        })
    }
  })
  return pieces
}

/** The search page with a query ready. */
export const searchHref = (query: string) => `/search?${new URLSearchParams({ q: query })}`
