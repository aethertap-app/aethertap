import { CardLink } from '@/components/card-preview'
import { ManaText } from '@/components/mana'
import { splitCardText } from '@/lib/card-links'
import type { CardView } from '@/lib/decks'

/**
 * Plain text with every known card name drawn as a link, through ManaText for the rest so mana and
 * tap symbols still show. `cards` is keyed by lowercase name; a double faced card matches each face.
 */
export function LinkedText({
  text,
  cards,
  symbolClass,
}: {
  text: string
  cards: Record<string, CardView>
  symbolClass?: string
}) {
  return (
    <>
      {splitCardText(text, cards).map((piece, i) =>
        piece.kind === 'card' ? (
          <CardLink key={i} card={piece.card}>
            {piece.text}
          </CardLink>
        ) : (
          <ManaText key={i} text={piece.text} symbolClass={symbolClass} />
        ),
      )}
    </>
  )
}
