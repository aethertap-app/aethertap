import { useState } from 'react'

import { ArtImg } from '@/components/art-img'
import { Check } from '@/components/layout'
import { commanderText, lendersOf, type GameDeck } from '@/lib/game'
import { cn } from '@/lib/utils'

/** The player's own decks and no deck at all; every other source is the id of the user lending. */
const OWN = 'own'
const NONE = 'none'

/** The deck a seat plays, in two steps: whose decks, the player's own or another
 * player's decks to borrow, then the deck. Never one list of everybody's. It is drawn in the
 * tile itself rather than in a drop-down, which would open upright over the page whatever way the
 * tile is turned. On a short tile the sources stand beside the decks. */
export function SeatDeck({
  decks,
  user,
  deck,
  onPick,
  children,
}: {
  decks: readonly GameDeck[]
  /** The user in the seat; null for a guest, who has no decks and can only borrow. */
  user: number | null
  /** The id of the seat's deck, null for none. */
  deck: number | null
  onPick: (deck: GameDeck | null) => void
  /** What a seat with no deck picks instead: its commander. */
  children: React.ReactNode
}) {
  const own = decks.filter((d) => d.user_id === user)
  const lenders = lendersOf(decks, user)
  const lender = lenders.find((l) => l.decks.some((d) => d.deck_id === deck))
  const [from, setFrom] = useState(lender ? String(lender.user_id) : deck !== null || own.length ? OWN : NONE)
  const offered = from === OWN ? own : (lenders.find((l) => String(l.user_id) === from)?.decks ?? [])
  const sources = [
    ...(user === null ? [] : [{ value: OWN, label: 'My decks' }]),
    ...lenders.map((l) => ({ value: String(l.user_id), label: `${l.username}'s decks` })),
    { value: NONE, label: 'No deck' },
  ]
  return (
    <div className="flex flex-col gap-2 tile-short:flex-row">
      <div
        role="group"
        aria-label="Deck from"
        className="flex flex-wrap gap-1 tile-short:w-28 tile-short:shrink-0 tile-short:flex-col tile-short:flex-nowrap"
      >
        {sources.map((s) => (
          <button
            key={s.value}
            type="button"
            aria-pressed={from === s.value}
            onClick={() => {
              setFrom(s.value)
              if (s.value === NONE && deck !== null) onPick(null)
            }}
            className={cn(
              'min-h-11 min-w-0 flex-auto truncate rounded-card border px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-accent tile-short:flex-none',
              from === s.value
                ? 'border-accent/60 bg-accent/12 text-accent-hi'
                : 'border-line-strong text-ink-dim hover:text-ink',
            )}
          >
            {s.label}
          </button>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        {from === NONE ? (
          children
        ) : offered.length === 0 ? (
          <p className="py-3 text-sm text-ink-faint">No decks yet</p>
        ) : (
          <ul className="space-y-0.5">
            {offered.map((d) => {
              const on = d.deck_id === deck
              const commander = commanderText(d.commanders)
              return (
                <li key={d.deck_id}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => onPick(d)}
                    className={cn(
                      'flex min-h-13 w-full items-center gap-3 rounded-card px-1.5 py-1 text-left focus-visible:outline-2 focus-visible:outline-accent',
                      on ? 'bg-accent/20' : 'hover:bg-accent/12',
                    )}
                  >
                    <SeatArt src={d.art} />
                    <span className="grid min-w-0 flex-1">
                      <span className="truncate text-sm font-medium text-ink">{d.name}</span>
                      {commander ? <span className="truncate text-xs text-ink-faint">{commander}</span> : null}
                    </span>
                    {on ? <Check on /> : null}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}

/** A deck's or a commander's art in a row of the player settings, or an empty frame. */
export function SeatArt({ src }: { src: string | null }) {
  return (
    <span className="h-10 w-14 shrink-0 overflow-hidden rounded-sm border border-line bg-surface">
      {src ? <ArtImg src={src} window="list" className="size-full object-cover" /> : null}
    </span>
  )
}
