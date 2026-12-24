import { Mark } from '@/components/aethertap'
import { ArtImg } from '@/components/art-img'
import type { DeckSummary } from '@/lib/decks'
import { cn } from '@/lib/utils'

/** A deck's cover: the art its owner chose, else its commander's; the mark when the deck has no art. */
export function DeckCover({ deck, className }: { deck: DeckSummary; className: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'relative grid shrink-0 place-items-center overflow-hidden rounded-md bg-raised text-line-strong',
        className,
      )}
    >
      <Mark className="size-6" />
      <span className="absolute inset-0">
        <ArtImg src={deck.cover} window="list" className="size-full object-cover" />
      </span>
    </span>
  )
}
