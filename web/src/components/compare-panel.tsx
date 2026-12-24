import { useMutation } from '@tanstack/react-query'
import { ListRestart, Scale } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { CardDialog } from '@/components/card-dialog'
import { CardLink } from '@/components/card-preview'
import { Notice, Tip } from '@/components/layout'
import { ManaText } from '@/components/mana'
import { CountUp } from '@/components/aethertap'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { api, errorText } from '@/lib/api'
import { COLORS, deckStats, TYPES, type CardType, type Stats } from '@/lib/deck-stats'
import {
  compareDecks,
  counted,
  pastedAsDeckCards,
  type CompareDiff,
  type CompareLine,
  type Comparison,
  type DiffEntry,
  type TypeGroup,
} from '@/lib/compare'
import type { CardView, Deck } from '@/lib/decks'

/** The compare control: the button and its window. */
export function ComparePanel({ deck }: { deck: Deck }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button className="w-full" variant="outline" onClick={() => setOpen(true)}>
        <Scale />
        Compare
      </Button>
      <CompareDialog deck={deck} open={open} onOpenChange={setOpen} />
    </>
  )
}

/** A wide window holds the pasted list, then the comparison itself. The list
 * is looked up on Scryfall when Compare is pressed, the way an import looks its list up; nothing
 * is written to the deck. */
export function CompareDialog({
  deck,
  open,
  onOpenChange,
}: {
  deck: Deck
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [text, setText] = useState('')
  // The list folds away behind "Change list" once a comparison is on screen.
  const [editing, setEditing] = useState(true)
  const compare = useMutation({
    mutationFn: () => api<Comparison>(`/api/decks/${deck.id}/compare`, { method: 'POST', body: { text } }),
    onSuccess: () => setEditing(false),
    onError: (error) => toast.error(errorText(error)),
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* As wide as the Combos window, and the same phone fix: on a phone the dialog fills the
            screen (the base h-svh classes), so the 90vh cap only belongs from md up. The header is
            fixed; only the body below it scrolls. */}
      <DialogContent
        icon={Scale}
        title="Compare with another deck"
        actions={
          compare.data && !editing ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setEditing(true)}>
              <ListRestart className="size-4" />
              Change list
            </Button>
          ) : null
        }
        className="w-[95vw] max-w-[90rem] max-md:w-full sm:max-w-[90rem] md:max-h-[90vh]"
      >
        {editing || !compare.data ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault()
              compare.mutate()
            }}
          >
            <Textarea
              aria-label="Deck list"
              className="[field-sizing:fixed] min-h-28 font-mono text-xs"
              placeholder={'Commander\n1 Krenko, Mob Boss\n\nDeck\n1x Sol Ring (C19) 221\n4 Lightning Bolt lang:ja'}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <Button
              type="submit"
              size="sm"
              disabled={!text.trim()}
              busy={compare.isPending}
              failed={compare.isError}
              busyLabel="Comparing"
            >
              <Scale />
              Compare
            </Button>
          </form>
        ) : null}
        {compare.isError ? <Notice tone="bad">{errorText(compare.error)}</Notice> : null}
        {compare.data && !editing ? <CompareResult comparison={compare.data} deck={deck} /> : null}
      </DialogContent>
    </Dialog>
  )
}

/** What a comparison shows: the summary row, the two decks' statistics, and the differences
 * grouped by card type. Pure, so a test can render it. */
export function CompareResult({ comparison, deck }: { comparison: Comparison; deck: Deck }) {
  const [showShared, setShowShared] = useState(false)
  const diff = useMemo(() => compareDecks(deck.cards, comparison.cards), [deck.cards, comparison.cards])
  const youStats = useMemo(() => deckStats(deck.cards.filter(counted)), [deck.cards])
  const theyStats = useMemo(() => deckStats(pastedAsDeckCards(comparison.cards.filter(counted))), [comparison.cards])
  const deckIds = useMemo(() => new Set(deck.cards.map((c) => c.card.id)), [deck.cards])
  return (
    <div className="space-y-5">
      {diff.identical ? <p className="text-sm text-good">The two lists are the same.</p> : null}
      <SummaryRow diff={diff} />
      <StatsTable you={youStats} they={theyStats} showBracket={deck.format === 'commander'} />
      {diff.identical ? null : (
        <label className="flex w-fit items-center gap-2 text-xs text-ink-dim">
          <Switch checked={showShared} onCheckedChange={setShowShared} />
          Show shared
        </label>
      )}
      {diff.identical
        ? null
        : diff.groups.map((g) => {
            // A type with no difference is not shown, unless the shared cards are asked for.
            const differs = g.onlyYou.length + g.onlyThey.length + g.changed.length > 0
            if (!differs && !(showShared && g.shared.length > 0)) return null
            return (
              <TypeSection key={g.type} group={g} youStats={youStats} theyStats={theyStats} showShared={showShared} />
            )
          })}
      <LineList title="Lines not read" lines={comparison.unreadable} />
      <LineList title="Not matched" lines={comparison.misses} />
      {/* Pasted cards the deck does not hold open their own dialog. */}
      <CardDialog cards={comparison.cards.filter((c) => !deckIds.has(c.card.id)).map((c) => c.card)} />
    </div>
  )
}

/** The four groups at a glance: how many names fall in each. */
function SummaryRow({ diff }: { diff: CompareDiff }) {
  const items = [
    { label: 'Shared', value: diff.shared, tone: 'text-ink' },
    { label: 'Only yours', value: diff.onlyYou, tone: 'text-accent' },
    { label: 'Only theirs', value: diff.onlyThey, tone: 'text-highlight' },
    { label: 'Count changed', value: diff.changed, tone: 'text-ink' },
  ]
  return (
    <dl className="grid grid-cols-2 gap-2 md:grid-cols-4">
      {items.map((s) => (
        <div key={s.label} className="rounded-lg border border-line bg-raised/30 p-3">
          <dt className="text-2xs tracking-wide text-ink-faint uppercase">{s.label}</dt>
          <dd className={`text-xl font-semibold ${s.tone}`}>
            <CountUp to={s.value} /> <span className="text-2xs font-normal text-ink-faint">names</span>
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** A signed number for the difference column: positive when they hold more. */
const signed = (n: number, digits = 0, prefix = '') => {
  const rounded = Number(n.toFixed(digits))
  const v = `${prefix}${Math.abs(rounded).toFixed(digits)}`
  return rounded > 0 ? `+${v}` : rounded < 0 ? `-${v}` : v
}
/** A card's price as the rows show it; empty when Scryfall holds none. */
const priceText = (card: CardView) => (card.price_usd ? `$${Number(card.price_usd).toFixed(2)}` : '')
/** One side's total for a type, in copies. */
const typeTotal = (s: Stats, type: CardType) => s.types.find((t) => t.type === type)?.count ?? 0

/** One row of the statistics: a label, both sides' values and the signed difference. */
interface StatRow {
  label: string
  you: string
  they: string
  diff: string
}
/** One block of the statistics: the You / They / Difference headers and its rows. */
function StatTable({ rows }: { rows: StatRow[] }) {
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="text-2xs tracking-wide text-ink-faint uppercase">
          <th className="pb-1 text-left font-normal" />
          <th className="pb-1 text-right font-normal text-accent">You</th>
          <th className="pb-1 text-right font-normal text-highlight">They</th>
          <th className="pb-1 text-right font-normal">Difference</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label} className="border-t border-line/60">
            <td className="py-1 pr-2 text-ink-faint">{r.label}</td>
            <td className="py-1 text-right text-ink-dim">{r.you}</td>
            <td className="py-1 text-right text-ink-dim">{r.they}</td>
            <td className="py-1 text-right text-ink-dim">{r.diff}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** The two decks side by side. From lg up, three blocks beside each other: the card types, the
 * rest of the statistics with the colours under their own heading, and the mana curve with both
 * decks' bars together. Below lg they stack. */
function StatsTable({ you, they, showBracket }: { you: Stats; they: Stats; showBracket: boolean }) {
  const peak = Math.max(1, ...you.curve, ...they.curve)
  const typeRows: StatRow[] = []
  for (const type of [...TYPES, 'Other' as const]) {
    const a = typeTotal(you, type)
    const b = typeTotal(they, type)
    if (a === 0 && b === 0) continue
    typeRows.push({ label: type, you: `${a}`, they: `${b}`, diff: signed(b - a) })
  }
  const mainRows: StatRow[] = [
    {
      label: 'Average mana value',
      you: you.averageValue.toFixed(2),
      they: they.averageValue.toFixed(2),
      diff: signed(they.averageValue - you.averageValue, 2),
    },
    {
      label: 'Price',
      you: `$${you.price.toFixed(2)}`,
      they: `$${they.price.toFixed(2)}`,
      diff: signed(they.price - you.price, 2, '$'),
    },
    {
      label: 'Game Changers',
      you: `${you.gameChangers.length}`,
      they: `${they.gameChangers.length}`,
      diff: signed(they.gameChangers.length - you.gameChangers.length),
    },
  ]
  if (showBracket) {
    mainRows.push({ label: 'Bracket', you: you.bracket, they: they.bracket, diff: '\u2014' })
  }
  const colourRows: StatRow[] = []
  for (const color of COLORS) {
    const a = you.colors[color.key]
    const b = they.colors[color.key]
    if (a === 0 && b === 0) continue
    colourRows.push({ label: color.label, you: `${a}`, they: `${b}`, diff: signed(b - a) })
  }
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <StatTable rows={typeRows} />
      <div>
        <StatTable rows={mainRows} />
        {colourRows.length ? (
          <>
            <h4 className="mt-3 text-2xs font-semibold tracking-wider text-ink-faint uppercase">Colours</h4>
            <StatTable rows={colourRows} />
          </>
        ) : null}
      </div>
      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-2xs tracking-wide text-ink-faint uppercase">Mana curve</span>
          <span className="flex items-center gap-3 text-2xs text-ink-faint">
            <span className="flex items-center gap-1">
              <span className="size-2 rounded-sm bg-accent" /> You
            </span>
            <span className="flex items-center gap-1">
              <span className="size-2 rounded-sm bg-chart" /> They
            </span>
          </span>
        </div>
        <div className="grid h-24 grid-cols-8 items-end gap-x-1.5">
          {you.curve.map((n, i) => (
            <Tip key={i} content={`You ${n}, they ${they.curve[i] ?? 0} at ${i === 7 ? '7 or more' : i}`}>
              <div className="flex h-full items-end justify-center gap-px">
                <div className="w-1/2 rounded-sm bg-accent/80" style={{ height: `${(n / peak) * 100}%` }} />
                <div
                  className="w-1/2 rounded-sm bg-chart/80"
                  style={{ height: `${((they.curve[i] ?? 0) / peak) * 100}%` }}
                />
              </div>
            </Tip>
          ))}
        </div>
        <div className="mt-1 grid grid-cols-8 gap-x-1.5 text-center text-2xs text-ink-faint">
          {you.curve.map((_, i) => (
            <span key={i}>{i === 7 ? '7+' : i}</span>
          ))}
        </div>
      </div>
    </div>
  )
}

/** One card type: both sides' totals, then the differences in two columns, the cards whose
 * counts differ, and the shared cards when they are asked for. */
function TypeSection({
  group,
  youStats,
  theyStats,
  showShared,
}: {
  group: TypeGroup
  youStats: Stats
  theyStats: Stats
  showShared: boolean
}) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold tracking-wider text-ink-dim uppercase">
        {group.type}: you <span className="text-accent">{typeTotal(youStats, group.type)}</span>, they{' '}
        <span className="text-highlight">{typeTotal(theyStats, group.type)}</span>
      </h3>
      {/* Two columns side by side from md up; below it they stack, each still labelled. */}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="in-left">
          <SideColumn title="Only yours" entries={group.onlyYou} side="you" />
        </div>
        <div className="in-right">
          <SideColumn title="Only theirs" entries={group.onlyThey} side="they" />
        </div>
      </div>
      {group.changed.length ? (
        <div>
          <h4 className="text-2xs font-semibold tracking-wider text-ink-faint uppercase">Count changed</h4>
          {/* The rows flow into more columns on wide screens, still reading downward. */}
          <ul className="mt-1 space-y-1 md:columns-2 xl:columns-4">
            {group.changed.map((e) => {
              const d = e.they - e.you
              return (
                <li key={e.key} className="flex min-w-0 break-inside-avoid items-baseline gap-2 text-sm">
                  <span className="min-w-0 grow truncate">
                    <CardLink card={(e.youCard ?? e.theyCard)!}>{e.name}</CardLink>
                  </span>
                  <span className="shrink-0 text-xs text-ink-faint">
                    <span className="text-accent">you {e.you}</span>,{' '}
                    <span className="text-highlight">they {e.they}</span> ({d > 0 ? `+${d}` : d})
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
      {showShared && group.shared.length ? (
        <div>
          <h4 className="text-2xs font-semibold tracking-wider text-ink-faint uppercase">Shared</h4>
          <ul className="mt-1 space-y-1 md:columns-2 xl:columns-4">
            {group.shared.map((e) => {
              const card = (e.youCard ?? e.theyCard)!
              return (
                <li key={e.key} className="flex min-w-0 break-inside-avoid items-baseline gap-2 text-sm">
                  <span className="w-7 shrink-0 text-right text-ink-faint">{e.you}</span>
                  <span className="min-w-0 grow truncate">
                    <CardLink card={card}>{e.name}</CardLink>
                  </span>
                  <span className="shrink-0 text-xs text-ink-faint">{priceText(card)}</span>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </section>
  )
}

/** One side's column of a type: the cards only that side has, each with its copies, its name as a
 * link and its price. From xl up the rows flow into two columns, still reading downward. */
function SideColumn({ title, entries, side }: { title: string; entries: DiffEntry[]; side: 'you' | 'they' }) {
  return (
    <div className="min-w-0">
      <h4
        className={`text-2xs font-semibold tracking-wider uppercase ${side === 'you' ? 'text-accent' : 'text-highlight'}`}
      >
        {title}
      </h4>
      {entries.length === 0 ? (
        <p className="mt-1 text-sm text-ink-faint">None</p>
      ) : (
        <ul className="mt-1 space-y-1 xl:columns-2">
          {entries.map((e) => {
            const card = (side === 'you' ? e.youCard : e.theyCard)!
            const count = side === 'you' ? e.you : e.they
            return (
              <li key={e.key} className="flex min-w-0 break-inside-avoid items-baseline gap-2 text-sm">
                <span className="w-7 shrink-0 text-right text-ink-faint">{count}</span>
                <span className="min-w-0 grow truncate">
                  <CardLink
                    card={card}
                    className={
                      side === 'you'
                        ? undefined
                        : 'font-medium text-highlight underline decoration-dotted underline-offset-2'
                    }
                  >
                    {e.name}
                  </CardLink>
                </span>
                <span className="shrink-0 text-xs text-ink-faint">{priceText(card)}</span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** Lines that could not be read or matched, each with its reason; never dropped silently. */
function LineList({ title, lines }: { title: string; lines: CompareLine[] }) {
  if (lines.length === 0) return null
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold tracking-wider text-ink-dim uppercase">
        {title} <span className="text-accent">({lines.length})</span>
      </h3>
      <ul className="space-y-1 text-xs">
        {lines.map((u, i) => (
          <li key={i} className="flex flex-wrap items-baseline gap-x-2">
            <span className="min-w-0 font-mono text-ink">
              <ManaText text={u.text} />
            </span>
            <span className="shrink-0 text-bad">{u.reason}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
