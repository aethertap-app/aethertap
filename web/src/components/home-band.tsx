import { Layers, Printer } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import { Mark } from '@/components/aethertap'
import { ArtImg } from '@/components/art-img'
import { DeckCover } from '@/components/deck-cover'
import { TagChip } from '@/components/deck-tags'
import { MakePrint } from '@/components/deck-windows'
import { CreateDeck } from '@/components/create-deck'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { agoText } from '@/lib/dates'
import { deckStats, type Stats } from '@/lib/deck-stats'
import { formatName, shownDecks, useDeck, type Deck, type DeckSummary } from '@/lib/decks'
import { cn } from '@/lib/utils'

/** The band across the top of Home: the deck changed last, then the four before it. */
export function HomeBand({ decks }: { decks: DeckSummary[] }) {
  const [last, ...others] = shownDecks(decks, 'all', 'newest').slice(0, 5)
  return (
    <Card role="region" aria-label="Decks changed last" className="gap-0 overflow-hidden bg-surface py-0 shadow-raised">
      {last ? (
        <>
          <LastDeck key={last.id} deck={last} />
          {others.length > 0 ? (
            <div className="flex items-center gap-x-6 gap-y-1 border-t border-line px-4 py-3 max-md:flex-col max-md:items-stretch">
              <ul className="grid grow gap-x-4 gap-y-1 md:grid-cols-2 lg:grid-cols-4">
                {others.map((d) => (
                  <li key={d.id} className="min-w-0">
                    <Link
                      to={`/decks/${d.id}`}
                      title={d.name}
                      className="group flex min-h-11 items-center gap-3 rounded-md py-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <DeckCover deck={d} className="h-11 w-15" />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold text-ink group-hover:underline">
                          {d.name}
                        </span>
                        <span className="block truncate text-xs text-ink-faint">
                          {d.format ? `${formatName(d.format)}, ${agoText(d.updated_at)}` : agoText(d.updated_at)}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              <Link
                to="/decks"
                className="flex min-h-11 shrink-0 items-center self-center rounded-md px-1 text-sm font-medium text-accent-hi underline underline-offset-4 outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring max-md:self-start"
              >
                All decks
              </Link>
            </div>
          ) : null}
        </>
      ) : (
        <NoDecks />
      )}
    </Card>
  )
}

/** A long name steps down in size rather than being cut. A deck's name holds 120 characters at most. */
function nameSize(name: string) {
  if (name.length > 60) return 'text-xl'
  return name.length > 24 ? 'text-2xl max-md:text-xl' : 'text-3xl max-md:text-2xl'
}

function LastDeck({ deck }: { deck: DeckSummary }) {
  const [printing, setPrinting] = useState(false)
  const full = useDeck(deck.id).data
  const stats = full ? deckStats(full.cards) : null
  return (
    <div className="relative flex min-h-85 items-center max-md:block">
      {/* The art fades into the panel under the words, which stand on the panel's own colour. */}
      <div
        aria-hidden
        className="absolute inset-y-0 right-0 grid w-[68%] place-items-center bg-raised text-line-strong max-md:relative max-md:h-44 max-md:w-full"
      >
        <Mark className="size-24" />
        <span className="absolute inset-0 overflow-hidden">
          <ArtImg src={deck.cover} window="home" className="size-full object-cover object-[50%_22%]" />
        </span>
        <span className="absolute inset-0 bg-linear-to-r from-surface from-0% via-surface/85 via-[35%] to-transparent to-[70%] max-md:hidden" />
      </div>
      <div className="relative max-w-120 min-w-0 grow space-y-3 p-8 max-md:max-w-none max-md:p-4">
        <h2
          className={cn('font-bold tracking-tight text-balance [overflow-wrap:anywhere] text-ink', nameSize(deck.name))}
        >
          {deck.name}
        </h2>
        <p className="text-base text-ink-dim">{deckLine(deck, full, stats)}</p>
        {deck.tags.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {deck.tags.map((t) => (
              <TagChip key={t} tag={t} />
            ))}
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2 pt-2">
          <Button asChild className="h-10 pointer-coarse:min-h-11">
            <Link to={`/decks/${deck.id}`}>
              <Layers />
              Open deck
            </Link>
          </Button>
          <Button
            variant="outline"
            className="h-10 pointer-coarse:min-h-11"
            disabled={!full || full.cards.length === 0}
            onClick={() => setPrinting(true)}
          >
            <Printer />
            Make a print
          </Button>
        </div>
      </div>
      {stats && stats.curve.some((n) => n > 0) ? <Curve stats={stats} /> : null}
      {full ? <MakePrint deck={full} open={printing} onOpenChange={setPrinting} /> : null}
    </div>
  )
}

/** "Sauron, the Dark Lord. Commander, 100 cards, 36 of them lands. Changed 2 hours ago." What only the
 * whole deck tells joins once it is read. */
function deckLine(deck: DeckSummary, full: Deck | undefined, stats: Stats | null) {
  const commanders = full?.cards.filter((c) => c.board === 'commander').map((c) => c.card.name) ?? []
  const count = stats?.played ?? deck.cards
  const parts = [`${count} ${count === 1 ? 'card' : 'cards'}`]
  if (deck.format) parts.unshift(formatName(deck.format))
  if (stats && stats.lands > 0) parts.push(`${stats.lands} of them lands`)
  return [commanders.join(' and '), parts.join(', '), `Changed ${agoText(deck.updated_at)}`]
    .filter(Boolean)
    .map((s) => `${s}.`)
    .join(' ')
}

/** The deck's mana curve: lands left out, 7 and up together. */
function Curve({ stats }: { stats: Stats }) {
  const top = Math.max(...stats.curve)
  return (
    <figure className="absolute right-5 bottom-5 w-66 rounded-lg border border-line bg-surface/88 p-3.5 max-lg:hidden max-md:static max-md:mx-4 max-md:mb-4 max-md:block max-md:w-auto">
      <figcaption className="flex justify-between text-xs text-ink-dim">
        <span>Mana curve</span>
        <span>{stats.averageValue.toFixed(1)} on average</span>
      </figcaption>
      <ol className="mt-2 grid grid-cols-8 items-end gap-1.5">
        {stats.curve.map((n, value) => {
          const label = value === 7 ? '7+' : String(value)
          return (
            <li key={label} className="text-center text-2xs">
              <span className="sr-only">
                Mana value {label}: {n} {n === 1 ? 'card' : 'cards'}
              </span>
              <span aria-hidden className="block font-semibold text-ink">
                {n || ''}
              </span>
              <span
                aria-hidden
                className="block rounded-t-xs bg-chart"
                style={{ height: `${Math.max(2, Math.round((n / top) * 52))}px`, opacity: n ? 1 : 0.25 }}
              />
              <span aria-hidden className="block pt-0.5 text-ink-faint">
                {label}
              </span>
            </li>
          )
        })}
      </ol>
    </figure>
  )
}

function NoDecks() {
  return (
    <div className="flex min-h-85 flex-col items-center justify-center gap-2 p-6 text-center">
      <Mark className="size-16 text-ink-faint" />
      <p className="mt-3 text-lg font-semibold text-ink">No decks yet</p>
      <p className="text-sm text-ink-dim">Start one from nothing, or bring in one you already have.</p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <CreateDeck className="pointer-coarse:min-h-11" />
      </div>
    </div>
  )
}
