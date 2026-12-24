import { ArrowDown, ArrowUp } from 'lucide-react'
import { useState } from 'react'

import { CardLink } from '@/components/card-preview'
import { TwoFaced } from '@/components/flip-card'
import { Check, Clip } from '@/components/layout'
import { ManaCost } from '@/components/mana'
import type { CardView } from '@/lib/decks'

export interface CardRow {
  key: string | number
  card: CardView
  /** Drawn in the first column when given, such as a deck's quantity stepper. */
  quantity?: { value: number; cell: React.ReactNode }
  actions?: React.ReactNode
  /** Set when the card can be ticked: the checkbox in the first column toggles it, the row still opens the card. */
  select?: { on: boolean; toggle: () => void }
  /** Set when the row can be dragged: it calls this on drag start, the page decides what the drag carries. */
  drag?: (e: React.DragEvent) => void
}

const RARITY = ['common', 'uncommon', 'rare', 'mythic']

type Column = 'quantity' | 'name' | 'value' | 'type' | 'set' | 'rarity' | 'price'

const SORT: Record<Column, (r: CardRow) => string | number> = {
  quantity: (r) => r.quantity?.value ?? 0,
  name: (r) => r.card.name,
  value: (r) => r.card.cmc,
  type: (r) => r.card.type_line,
  set: (r) => `${r.card.set} ${r.card.collector_number.padStart(6, '0')}`,
  rarity: (r) => RARITY.indexOf(r.card.rarity),
  price: (r) => Number(r.card.price_usd ?? -1),
}

/** Cards as a table, sorted by the column whose header was clicked, in the order given otherwise. */
export function CardTable({ rows, onOpen }: { rows: CardRow[]; onOpen: (card: CardView) => void }) {
  const [sort, setSort] = useState<{ by: Column; up: boolean } | null>(null)
  const withQuantity = rows.some((r) => r.quantity)
  const withSelect = rows.some((r) => r.select)
  const sorted = sort
    ? [...rows].sort((a, b) => {
        const x = SORT[sort.by](a)
        const y = SORT[sort.by](b)
        const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
        return (sort.up ? order : -order) || a.card.name.localeCompare(b.card.name)
      })
    : rows
  const head = (by: Column, label: string, className = '') => (
    <th className={`px-3 py-2 font-medium ${className}`}>
      <button
        type="button"
        className="inline-flex cursor-pointer items-center gap-1 hover:text-ink"
        onClick={() => setSort((s) => (s?.by === by ? (s.up ? { by, up: false } : null) : { by, up: true }))}
      >
        {label}
        {sort?.by === by ? sort.up ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : null}
      </button>
    </th>
  )
  return (
    <>
      {/* The box decides which columns fit, not the window: a side panel and the sidebar both take room.
          Where Type has no column it stands small under the name. */}
      <div className="@container overflow-x-auto">
        <table className="w-full text-left text-xs max-md:hidden">
          <thead className="border-b border-line text-2xs tracking-wide text-ink-faint uppercase">
            <tr>
              {withSelect ? <th className="w-8 px-3" /> : null}
              {withQuantity ? head('quantity', 'Qty', 'w-24') : null}
              {head('name', 'Name')}
              {head('value', 'Cost')}
              {head('type', 'Type', 'hidden @3xl:table-cell')}
              {head('set', 'Set', 'hidden @4xl:table-cell')}
              {head('rarity', 'Rarity', 'hidden @5xl:table-cell')}
              {head('price', 'Price', 'text-right')}
              <th className="w-10" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {sorted.map((r) => (
              <tr key={r.key} className="hover:bg-raised/40" draggable={r.drag !== undefined} onDragStart={r.drag}>
                {withSelect ? (
                  <td className="w-8 px-3 py-1.5 align-middle">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={r.select?.on ?? false}
                      aria-label={`Select ${r.card.name}`}
                      className="cursor-pointer"
                      onClick={() => r.select?.toggle()}
                    >
                      <Check on={r.select?.on ?? false} />
                    </button>
                  </td>
                ) : null}
                {withQuantity ? <td className="px-3 py-1">{r.quantity?.cell}</td> : null}
                <td className="w-full max-w-0 px-3 py-1.5 @3xl:w-1/2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    {/* The table's own truncating wrapper; the link stays inline inside it. */}
                    <span className="block min-w-0 truncate">
                      <CardLink
                        card={r.card}
                        onOpen={() => onOpen(r.card)}
                        className="text-sm font-medium text-ink hover:underline"
                      />
                    </span>
                    {r.card.back_image ? <TwoFaced /> : null}
                  </span>
                  <span className="block truncate text-2xs text-ink-faint @3xl:hidden">{r.card.type_line}</span>
                </td>
                <td className="px-3 py-1.5 whitespace-nowrap">
                  <ManaCost cost={r.card.mana_cost} />
                </td>
                <td className="hidden w-1/2 max-w-0 px-3 py-1.5 text-ink-dim @3xl:table-cell">
                  <Clip>{r.card.type_line}</Clip>
                </td>
                <td className="hidden px-3 py-1.5 font-mono text-2xs whitespace-nowrap text-ink-faint uppercase @4xl:table-cell">
                  {r.card.set} {r.card.collector_number}
                </td>
                <td className="hidden px-3 py-1.5 text-ink-dim capitalize @5xl:table-cell">{r.card.rarity}</td>
                <td className="px-3 py-1.5 text-right text-ink-dim">
                  {r.card.price_usd ? `$${r.card.price_usd}` : ''}
                </td>
                <td className="px-2 py-1 text-right">{r.actions}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* On a phone the table is too wide to use, so each row stacks into a list item: tick box,
          quantity, name with the mana cost under it (opens the card, as a tap does in the table), and the row's
          actions, all reachable by tap at 44 px. The same sorted rows feed it; hidden from 768 px. */}
      <ul className="divide-y divide-line md:hidden">
        {sorted.map((r) => (
          <li key={r.key} className="flex items-center gap-2 px-3 py-1">
            {withSelect ? (
              <button
                type="button"
                role="checkbox"
                aria-checked={r.select?.on ?? false}
                aria-label={`Select ${r.card.name}`}
                className="grid size-11 shrink-0 cursor-pointer place-items-center"
                onClick={() => r.select?.toggle()}
              >
                <Check on={r.select?.on ?? false} />
              </button>
            ) : null}
            {withQuantity ? <span className="shrink-0">{r.quantity?.cell}</span> : null}
            <button
              type="button"
              onClick={() => onOpen(r.card)}
              className="min-w-0 grow cursor-pointer space-y-1 py-2 text-left"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="block min-w-0 text-sm font-medium break-words text-ink">{r.card.name}</span>
                {r.card.back_image ? <TwoFaced /> : null}
              </span>
              {r.card.mana_cost ? (
                <span className="block">
                  <ManaCost cost={r.card.mana_cost} />
                </span>
              ) : null}
            </button>
            {r.actions ? <span className="shrink-0">{r.actions}</span> : null}
          </li>
        ))}
      </ul>
    </>
  )
}
