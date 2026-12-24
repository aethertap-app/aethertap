/** The charts of the statistics page, drawn with the shadcn Chart on recharts in Aethertap's colours:
 * games and wins in the orange highlight, the win rate in the violet accent. Each tooltip is shadcn's
 * own `ChartTooltipContent`. The track blue is a status colour and is never used here. */

import { Bar, Cell, ComposedChart, Line, Pie, PieChart, ReferenceLine, XAxis, YAxis } from 'recharts'

import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import type { MonthPoint, OutBySlice } from '@/lib/game-stats'
import { cn } from '@/lib/utils'

/** The games pale and the wins solid, both orange; the win rate a share, in violet. */
const monthsConfig = {
  games: { label: 'Games', color: 'color-mix(in srgb, var(--color-chart) 35%, var(--color-surface))' },
  wins: { label: 'Wins', color: 'var(--color-chart)' },
  rate: { label: 'Win rate %', color: 'var(--color-accent-hi)' },
} satisfies ChartConfig

/** What each mark of the months chart stands for. */
export function MonthsLegend({ className }: { className?: string }) {
  const entry = 'flex items-center gap-1.5'
  return (
    <ul className={cn('flex gap-4 text-2xs text-ink-dim', className)}>
      <li className={entry}>
        <span aria-hidden className="size-2.5 rounded-xs bg-chart/35" />
        Games
      </li>
      <li className={entry}>
        <span aria-hidden className="size-2.5 rounded-xs bg-chart" />
        Wins
      </li>
      <li className={entry}>
        <span aria-hidden className="h-0.5 w-3.5 rounded-full bg-accent-hi" />
        Win rate
      </li>
    </ul>
  )
}

/** The months: each a pale bar of its games with the wins solid inside it, the win rate over them as
 * a line on its own 0 to 100 scale, and a dashed line at half. The figures show on hover or a tap. */
export function MonthsChart({ points }: { points: MonthPoint[] }) {
  if (points.length === 0) return null
  const faint = { fontSize: 11, style: { fill: 'var(--color-ink-faint)' } }
  // Two month axes over each other, so the wins' bar lies inside the games' bar, not beside it.
  const bar = { yAxisId: 'games', maxBarSize: 56, radius: 4, isAnimationActive: false } as const
  return (
    <ChartContainer
      config={monthsConfig}
      className="aspect-auto h-[220px] w-full"
      role="img"
      aria-label="Games, wins and win rate by month"
    >
      <ComposedChart data={points} margin={{ top: 12, right: 14, bottom: 0, left: 14 }}>
        <XAxis
          xAxisId="games"
          dataKey="label"
          interval="equidistantPreserveStart"
          tickLine={false}
          axisLine={{ stroke: 'var(--color-line)' }}
          tick={faint}
        />
        <XAxis xAxisId="wins" dataKey="label" hide />
        <YAxis yAxisId="games" hide domain={[0, 'dataMax']} />
        <YAxis yAxisId="rate" hide domain={[0, 100]} />
        <ReferenceLine
          xAxisId="games"
          yAxisId="rate"
          y={50}
          stroke="var(--color-line-strong)"
          strokeDasharray="3 5"
          label={{ value: '50%', position: 'insideTopRight', fontSize: 11, fill: 'var(--color-ink-faint)' }}
        />
        <Bar {...bar} xAxisId="games" dataKey="games" fill="var(--color-games)" />
        <Bar {...bar} xAxisId="wins" dataKey="wins" fill="var(--color-wins)" />
        <Line
          xAxisId="games"
          yAxisId="rate"
          dataKey="rate"
          stroke="var(--color-rate)"
          strokeWidth={2.5}
          dot={{ r: 4, fill: 'var(--color-surface)', strokeWidth: 2 }}
          isAnimationActive={false}
        />
        <ChartTooltip
          cursor={false}
          content={<ChartTooltipContent labelFormatter={(_, marks) => marks[0]?.payload.label} />}
        />
      </ComposedChart>
    </ChartContainer>
  )
}

/** How you went out: a donut with its total in the middle, and each way with its count beside it. */
export function OutByDonut({ slices, total }: { slices: OutBySlice[]; total: number }) {
  const config: ChartConfig = Object.fromEntries(slices.map((s) => [s.label, { label: s.label, color: s.colour }]))
  return (
    <div className="flex items-center gap-4">
      <div className="relative size-28 shrink-0">
        <ChartContainer
          config={config}
          className="aspect-square size-full"
          role="img"
          aria-label={`How you went out in ${total} games you did not win`}
        >
          <PieChart>
            <Pie
              data={slices}
              dataKey="value"
              nameKey="label"
              innerRadius="72%"
              outerRadius="100%"
              stroke="var(--color-surface)"
              strokeWidth={2}
              isAnimationActive={false}
            >
              {slices.map((s) => (
                <Cell key={s.key} fill={s.colour} />
              ))}
            </Pie>
          </PieChart>
        </ChartContainer>
        <span aria-hidden className="absolute inset-0 grid place-items-center text-xl font-bold text-ink">
          {total}
        </span>
      </div>
      <ul className="min-w-0 grow space-y-1 text-xs">
        {slices.map((s) => (
          <li key={s.key} className="flex items-center gap-2">
            <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: s.colour }} />
            <span className="min-w-0 grow text-ink-dim">{s.label}</span>
            <span className="text-ink">{s.value}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
