import { Minus, Plus } from 'lucide-react'

import type { DeckCard } from '@/lib/decks'

/** The - and + control for a deck card's quantity, as the deck page wears it.
 * `full` says whether one more of this card is not allowed. */
export function Quantity({
  card,
  onStep,
  full = false,
}: {
  card: DeckCard
  onStep: (by: number) => void
  /** Whether the + is spent for this card. */
  full?: boolean
}) {
  return (
    <span className="flex shrink-0 items-center">
      <button
        type="button"
        aria-label={`One less ${card.card.name}`}
        className="grid size-6 place-items-center rounded text-ink-faint hover:bg-raised hover:text-ink disabled:opacity-30 max-md:min-h-11 max-md:min-w-11"
        disabled={card.quantity <= 1}
        onClick={() => onStep(-1)}
      >
        <Minus className="size-3" />
      </button>
      <span className="w-6 text-center text-xs font-medium text-highlight">{card.quantity}</span>
      <button
        type="button"
        aria-label={`One more ${card.card.name}`}
        className="grid size-6 place-items-center rounded text-ink-faint hover:bg-raised hover:text-ink disabled:opacity-30 max-md:min-h-11 max-md:min-w-11"
        disabled={full}
        onClick={() => onStep(1)}
      >
        <Plus className="size-3" />
      </button>
    </span>
  )
}
