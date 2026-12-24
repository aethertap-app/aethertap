import { ChartColumn } from 'lucide-react'
import { useMemo } from 'react'

import { Tip } from '@/components/layout'
import { ManaSymbol } from '@/components/mana'
import { Option, Panel } from '@/components/panel'
import { CardLink } from '@/components/card-preview'
import { RARITIES } from '@/lib/deck-stats'
import type { CardView } from '@/lib/decks'
import { findCardByName } from '@/lib/find-card-by-name'
import { RESULT_COLOURS, resultStats } from '@/lib/result-stats'

const usd = (n: number) => `$${n.toFixed(2)}`

/** One labelled bar, its length against the largest in its group. */
function Bar({ label, count, peak }: { label: React.ReactNode; count: number; peak: number }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-24 shrink-0 text-ink-faint">{label}</span>
      <span className="h-1.5 grow overflow-hidden rounded-full bg-raised">
        <span className="block h-full bg-accent/70" style={{ width: `${(count / peak) * 100}%` }} />
      </span>
      <span className="w-10 shrink-0 text-right text-ink-dim">{count}</span>
    </div>
  )
}

/** What the loaded results hold: colours, curve, types, rarity and prices. */
export function ResultStatsPanel({ cards }: { cards: CardView[] }) {
  const s = useMemo(() => resultStats(cards), [cards])
  const dearestCard = s.price ? findCardByName(cards, s.price.dearest.name) : undefined
  const peak = (values: number[]) => Math.max(1, ...values)
  const curvePeak = peak(s.curve)
  const colourPeak = peak(Object.values(s.colours))
  const typePeak = peak(s.types.map((t) => t.count))
  const rarities = RARITIES.filter((r) => s.rarities[r])
  return (
    <Panel defaultOpen id="search-stats" title="Results statistics" icon={ChartColumn}>
      <p className="text-xs text-ink-dim">Statistics of currently loaded cards</p>
      <Option title="Colours">
        <div className="space-y-1">
          {RESULT_COLOURS.map((c) => (
            <Bar
              key={c}
              count={s.colours[c]}
              peak={colourPeak}
              label={
                c === 'M' ? (
                  'Multicolour'
                ) : (
                  <span className="inline-flex items-center gap-1.5">
                    <ManaSymbol symbol={`{${c}}`} />
                    {c === 'C' ? 'Colourless' : null}
                  </span>
                )
              }
            />
          ))}
        </div>
      </Option>
      <Option title="Mana curve">
        <div className="grid h-20 grid-cols-8 items-end gap-x-1.5">
          {s.curve.map((n, i) => (
            <Tip key={i} content={`${n} at ${i === 7 ? '7 or more' : i}`}>
              <div className="flex h-full flex-col justify-end">
                <div className="rounded-sm bg-chart/80" style={{ height: `${(n / curvePeak) * 100}%` }} />
              </div>
            </Tip>
          ))}
        </div>
        <div className="mt-1 grid grid-cols-8 gap-x-1.5 text-center text-2xs text-ink-faint">
          {s.curve.map((_, i) => (
            <span key={i}>{i === 7 ? '7+' : i}</span>
          ))}
        </div>
      </Option>
      <Option title="Types">
        <div className="space-y-1">
          {s.types.map((t) => (
            <Bar key={t.type} label={t.type} count={t.count} peak={typePeak} />
          ))}
        </div>
      </Option>
      <Option title="Rarity">
        <div className="space-y-1">
          {rarities.map((r) => (
            <Bar
              key={r}
              label={<span className="capitalize">{r}</span>}
              count={s.rarities[r]}
              peak={peak(rarities.map((x) => s.rarities[x]))}
            />
          ))}
        </div>
      </Option>
      {s.price ? (
        <Option title="Prices">
          <dl className="space-y-1 text-xs">
            <div className="flex justify-between">
              <dt className="text-ink-faint">Cheapest</dt>
              <dd className="text-ink-dim">{usd(s.price.cheapest)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-ink-faint">Median</dt>
              <dd className="text-ink-dim">{usd(s.price.median)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-ink-faint">Dearest</dt>
              <dd className="min-w-0 truncate text-ink-dim">
                {dearestCard ? (
                  <CardLink card={dearestCard} className="text-ink-dim hover:underline">
                    {s.price.dearest.name}
                  </CardLink>
                ) : (
                  s.price.dearest.name
                )}{' '}
                {usd(s.price.dearest.price)}
              </dd>
            </div>
          </dl>
        </Option>
      ) : null}
    </Panel>
  )
}
