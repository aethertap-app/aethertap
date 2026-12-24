/** The signed-in user's own figures: the You box on the Games tab and the whole Statistics tab. */

import { ChartColumn, Crown, History, Layers, Users } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { Loading, Mark } from '@/components/aethertap'
import { ArtImg } from '@/components/art-img'
import { Box, Clip, Notice } from '@/components/layout'
import { MonthsChart, MonthsLegend, OutByDonut } from '@/components/stat-charts'
import { Card } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { ScrollArea } from '@/components/ui/scroll-area'
import { errorText } from '@/lib/api'
import { formatLabel, type GameFormat } from '@/lib/game'
import {
  monthPoints,
  otherResults,
  outBySlices,
  streakText,
  topPlayed,
  useGameStats,
  winRate,
  winRateText,
  wonFirstText,
  type GameStats,
  type HeadToHead,
  type StatRow,
  type Streak,
} from '@/lib/game-stats'
import { nameColour } from '@/lib/players'
import { cn } from '@/lib/utils'

const label = 'text-2xs tracking-wide text-ink-faint uppercase'
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** Minutes as a length: "45 min", and from an hour up "1 h 08 min". */
function minutesText(minutes: number) {
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
}

/** The current run, short: W3 for three wins in a row, L2 for two losses, 0 for none. */
function StreakFigure({ streak }: { streak: Streak | null }) {
  const words = streakText(streak)
  if (!streak || !words) return <>0</>
  return (
    <span title={words}>
      <span aria-hidden>
        {streak.kind === 'win' ? 'W' : 'L'}
        {streak.count}
      </span>
      <span className="sr-only">{words}</span>
    </span>
  )
}

/** You, beside History: the four figures at a glance, the most played commander and the average
 * game, and the way to the Statistics tab. */
export function YouBox({ className }: { className?: string }) {
  const stats = useGameStats()
  const data = stats.data
  const most = data ? topPlayed(data.by_commander, 1)[0] : undefined
  return (
    <Box title="You" icon={ChartColumn} className={className}>
      {stats.isError ? (
        <div className="p-4">
          <Notice tone="bad">{errorText(stats.error)}</Notice>
        </div>
      ) : !data ? (
        <Loading size="panel" label="Counting your games" />
      ) : data.games === 0 ? (
        <p className="p-4 text-sm text-ink-faint">Nothing played yet</p>
      ) : (
        <>
          <dl className="grid grid-cols-4 gap-x-3 gap-y-4 p-4 xl:grid-cols-2">
            <Figure word="Games">{data.games}</Figure>
            <Figure word="Wins">{data.wins}</Figure>
            <Figure word="Win rate">{winRateText(data.wins, data.games)}</Figure>
            <Figure word="Streak">
              <StreakFigure streak={data.streak} />
            </Figure>
          </dl>
          <dl className="space-y-1.5 border-t border-line px-4 py-3 text-xs">
            {most ? (
              <div className="flex justify-between gap-4">
                <dt className="shrink-0 text-ink-faint">Most played</dt>
                <dd className="min-w-0 text-right text-ink">{most.name}</dd>
              </div>
            ) : null}
            <div className="flex justify-between gap-4">
              <dt className="shrink-0 text-ink-faint">Average game</dt>
              <dd className="text-right text-ink">
                {minutesText(data.average_minutes)}, {plural(data.average_turns, 'turn')}
              </dd>
            </div>
          </dl>
          <Link
            to="/games?tab=stats"
            className="flex min-h-11 items-center px-4 pb-1 text-xs font-medium text-accent-hi hover:underline"
          >
            All your statistics
          </Link>
        </>
      )}
    </Box>
  )
}

/** One figure: the word small above, the number in orange. */
function Figure({ word, children }: { word: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className={label}>{word}</dt>
      <dd className="text-xl font-semibold text-highlight">{children}</dd>
    </div>
  )
}

/** The Statistics tab: the user's own games only. Each part is its own box; nothing played yet says so
 * in one line, and no empty chart is drawn. */
export function YourStats() {
  const stats = useGameStats()
  const data = stats.data
  if (stats.isError) return <Notice tone="bad">{errorText(stats.error)}</Notice>
  if (!data) return <Loading label="Counting your games" />
  if (data.games === 0) return <p className="text-sm text-ink-faint">Nothing played yet</p>
  const first = wonFirstText(data.first)?.split(' of ')
  return (
    <div className="space-y-4 md:space-y-6">
      <dl className="grid grid-cols-3 gap-2 md:gap-3 xl:grid-cols-6">
        <Tile word="Games">{data.games}</Tile>
        <Tile word="Wins">{data.wins}</Tile>
        <Tile word="Draws">{data.draws}</Tile>
        <Tile word="Win rate">{winRateText(data.wins, data.games)}</Tile>
        <Tile word="Streak">
          <StreakFigure streak={data.streak} />
        </Tile>
        {first ? (
          <Tile word="Won going first">
            {first[0]} <span className="text-sm font-medium text-ink-faint">of {first[1]}</span>
          </Tile>
        ) : null}
      </dl>
      <Box title="Win rate over time" icon={ChartColumn} aside={<MonthsLegend className="max-sm:hidden" />}>
        <div className="px-3 pt-2 pb-3 sm:px-4">
          <MonthsChart points={monthPoints(data.by_month)} />
          <MonthsLegend className="justify-center pt-2 sm:hidden" />
        </div>
      </Box>
      <div className="grid items-start gap-4 md:grid-cols-2 md:gap-6 xl:grid-cols-3">
        <PlayedBox title="Commanders" icon={Crown} rows={data.by_commander} empty="No commander played yet" art />
        <PlayedBox title="Decks" icon={Layers} rows={data.by_deck} empty="No deck played yet" />
        <GameShape data={data} />
      </div>
      <HeadToHeadBox opponents={data.opponents} commanders={data.against_commanders} />
    </div>
  )
}

/** One of the six figures on top, as its own tile. */
function Tile({ word, children }: { word: string; children: ReactNode }) {
  return (
    <Card className="min-w-0 justify-between gap-1 px-3 py-2.5 shadow-raised md:px-4 md:py-3">
      <dt className={label}>{word}</dt>
      <dd className="text-xl font-semibold text-highlight md:text-2xl">{children}</dd>
    </Card>
  )
}

/** What was played, most played first: the name, the win rate in orange with its bar, then the games
 * and wins. Commanders wear their art; a deck says its format. Past six the list scrolls. */
function PlayedBox({
  title,
  icon,
  rows,
  empty,
  art = false,
}: {
  title: string
  icon: typeof Crown
  rows: StatRow[]
  empty: string
  art?: boolean
}) {
  return (
    <Box title={title} icon={icon} count={rows.length}>
      {rows.length === 0 ? (
        <p className="p-4 text-sm text-ink-faint">{empty}</p>
      ) : (
        <ScrollArea viewportClassName="max-h-96">
          <ul className="py-1.5">
            {topPlayed(rows, rows.length).map((row) => {
              const played = `${plural(row.games, 'game')} · ${plural(row.wins, 'win')}`
              return (
                <li key={row.name} className="flex items-center gap-3 px-4 py-2">
                  {art ? <Thumb src={row.art} className="h-9 w-12" /> : null}
                  <div className="min-w-0 grow space-y-1">
                    <div className="flex items-baseline gap-2 text-sm">
                      <span className="min-w-0 grow font-medium text-ink">
                        <Clip>{row.name}</Clip>
                      </span>
                      <span className="font-semibold text-highlight">{winRateText(row.wins, row.games)}</span>
                    </div>
                    <Progress value={winRate(row.wins, row.games)} aria-label={`Win rate with ${row.name}`} />
                    <p className="text-2xs text-ink-faint">
                      {row.format ? `${formatLabel(row.format as GameFormat)} · ${played}` : played}
                    </p>
                  </div>
                </li>
              )
            })}
          </ul>
        </ScrollArea>
      )}
    </Box>
  )
}

/** A commander's art, small; the mark where there is none. */
function Thumb({ src, className }: { src: string | null; className: string }) {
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
        <ArtImg src={src} className="size-full object-cover" />
      </span>
    </span>
  )
}

/** The shape of the user's games: the averages, and how they went out in the games they did not win. */
function GameShape({ data }: { data: GameStats }) {
  const slices = outBySlices(data.out_by)
  const total = slices.reduce((sum, s) => sum + s.value, 0)
  return (
    <Box title="Game shape" icon={History} className="md:max-xl:col-span-2">
      <div className="space-y-4 p-4">
        <dl className="grid grid-cols-2 gap-3">
          <div>
            <dt className={label}>Average length</dt>
            <dd className="text-lg font-semibold text-ink">{minutesText(data.average_minutes)}</dd>
          </div>
          <div>
            <dt className={label}>Average turns</dt>
            <dd className="text-lg font-semibold text-ink">{data.average_turns}</dd>
          </div>
        </dl>
        {total > 0 ? (
          <div className="space-y-2.5">
            <h3 className={label}>How you went out</h3>
            <OutByDonut slices={slices} total={total} />
          </div>
        ) : null}
      </div>
    </Box>
  )
}

/** Head to head: the opponents and the opposing commanders met most, each a card. */
function HeadToHeadBox({ opponents, commanders }: { opponents: HeadToHead[]; commanders: HeadToHead[] }) {
  return (
    <Box title="Head to head" icon={Users}>
      {opponents.length === 0 && commanders.length === 0 ? (
        <p className="p-4 text-sm text-ink-faint">No games against anyone yet</p>
      ) : (
        <div className="space-y-5 p-4">
          <HeadToHeadGroup title="Opponents" rows={opponents} />
          <HeadToHeadGroup title="Opposing commanders" rows={commanders} art />
          <ul className="flex gap-4 text-2xs text-ink-faint">
            <li className="flex items-center gap-1.5">
              <span aria-hidden className="h-1.5 w-2.5 rounded-xs bg-chart" />
              Your wins
            </li>
            <li className="flex items-center gap-1.5">
              <span aria-hidden className="h-1.5 w-2.5 rounded-xs bg-line-strong" />
              Their wins
            </li>
          </ul>
        </div>
      )}
    </Box>
  )
}

function HeadToHeadGroup({ title, rows, art = false }: { title: string; rows: HeadToHead[]; art?: boolean }) {
  if (rows.length === 0) return null
  return (
    <div className="space-y-2.5">
      <h3 className={label}>{title}</h3>
      <ul className={cn('grid gap-2 sm:grid-cols-2 md:grid-cols-3 md:gap-3 xl:grid-cols-5', art && 'grid-cols-2')}>
        {rows.map((row) => {
          const others = otherResults(row)
          return (
            <li
              key={row.name}
              className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-ground"
            >
              {art ? <Thumb src={row.art} className="h-16 w-full rounded-none" /> : null}
              <div className="flex grow flex-col gap-2 p-3">
                <div className="flex items-baseline gap-2 text-sm">
                  {art ? null : (
                    <span
                      aria-hidden
                      className="size-2.5 shrink-0 self-center rounded-full"
                      style={{ backgroundColor: nameColour(row.name) }}
                    />
                  )}
                  <span className="min-w-0 grow font-medium text-ink">
                    <Clip>{row.name}</Clip>
                  </span>
                  <span className="font-semibold text-highlight">{winRateText(row.my_wins, row.games)}</span>
                </div>
                <div aria-hidden className="mt-auto flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-raised">
                  <span className="bg-chart" style={{ width: `${(row.my_wins / row.games) * 100}%` }} />
                  <span className="bg-line-strong" style={{ width: `${(row.their_wins / row.games) * 100}%` }} />
                </div>
                <p className="text-2xs text-ink-faint">
                  {plural(row.games, 'game')}
                  {'\u00a0· '}
                  <span className="whitespace-nowrap">
                    You {row.my_wins} · they {row.their_wins}
                  </span>
                  {others > 0 ? `\u00a0· others\u00a0${others}` : ''}
                </p>
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
