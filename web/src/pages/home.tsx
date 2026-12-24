import { ChartColumn, House, Search, Swords } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'

import { Loading } from '@/components/aethertap'
import { HomeBand } from '@/components/home-band'
import { Box, Notice, Page, PageHeader } from '@/components/layout'
import { PlayingNow } from '@/components/live-games'
import { CreateDeck } from '@/components/create-deck'
import { NewsPanel } from '@/components/news-panel'
import { PrintQueuePanel } from '@/components/print-queue'
import { SpoilersPanel } from '@/components/spoilers-panel'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errorText } from '@/lib/api'
import { useDecks } from '@/lib/decks'
import { lastMonths, monthLabel, useGameStats } from '@/lib/game-stats'
import { isMine, useLiveGames } from '@/lib/live-games'
import { searchHref } from '@/lib/type-line'
import { cn } from '@/lib/utils'

/** On a phone the header's buttons share one row, 44 px tall. */
const HEADER_BUTTON = 'max-md:min-w-0 max-md:flex-auto max-md:px-2! pointer-coarse:min-h-11'

/**
 * Home, where Aethertap opens: the deck changed last, the news, a game going on, the print queue and
 * the user's own games. On a wide screen the small panels stand in a column at the right; on a phone a
 * game going on comes first, since that is what a phone at the table is picked up for.
 */
export function HomePage() {
  const decks = useDecks()
  const playing = useLiveGames().data?.some(isMine) ?? false
  return (
    <Page>
      <div className="mx-auto max-w-400">
        <PageHeader title="Home" icon={House}>
          <div className="flex items-center gap-2 max-md:w-full">
            <FindCard />
            <Button asChild variant="outline" className={cn(HEADER_BUTTON, 'md:hidden')}>
              <Link to="/search">
                <Search />
                Find a card
              </Link>
            </Button>
            <CreateDeck brief className={HEADER_BUTTON} />
            <Button asChild variant="outline" className={HEADER_BUTTON}>
              <Link to="/games/new">
                <Swords />
                <span>
                  <span className="max-md:sr-only">New game</span>
                  <span aria-hidden className="md:hidden">
                    Game
                  </span>
                </span>
              </Link>
            </Button>
          </div>
        </PageHeader>
        <div
          className={cn(
            'grid gap-4 md:gap-5 xl:grid-cols-[minmax(0,1fr)_20rem]',
            playing && 'xl:grid-rows-[auto_auto_1fr]',
          )}
        >
          <div className="min-w-0 xl:col-span-2">
            {decks.isError ? (
              <Notice tone="bad">{errorText(decks.error)}</Notice>
            ) : decks.data ? (
              <HomeBand decks={decks.data} />
            ) : (
              <Loading label="Opening your decks" />
            )}
          </div>
          <NewsPanel className={cn('xl:col-start-1', playing && 'xl:row-span-2')} />
          {playing ? (
            <div className="min-w-0 max-xl:order-first xl:col-start-2">
              <PlayingNow brief />
            </div>
          ) : null}
          <div className="grid min-w-0 content-start items-start gap-4 md:gap-5 md:max-xl:grid-cols-2 xl:col-start-2">
            <SpoilersPanel />
            <PrintQueuePanel brief />
            <YourGames />
          </div>
        </div>
      </div>
    </Page>
  )
}

function FindCard() {
  const [text, setText] = useState('')
  const navigate = useNavigate()
  return (
    <form
      role="search"
      className="relative w-70 max-lg:w-44 max-md:hidden"
      onSubmit={(e) => {
        e.preventDefault()
        if (text.trim()) void navigate(searchHref(text.trim()))
      }}
    >
      <Search
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-faint"
      />
      <Input
        type="search"
        aria-label="Find a card"
        placeholder="Find a card"
        className="pl-9 pointer-coarse:min-h-11"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
    </form>
  )
}

/** The user's wins, and the games of the last six months with the wins inside them. */
function YourGames() {
  const stats = useGameStats()
  const data = stats.data
  const months = lastMonths(data?.by_month ?? [])
  const top = Math.max(1, ...months.map((m) => m.games))
  return (
    <Box
      title="Your games"
      icon={ChartColumn}
      aside={
        <Link
          to="/games?tab=stats"
          className="flex min-h-7 items-center rounded-md px-1 text-xs font-medium text-accent-hi outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
        >
          Statistics
        </Link>
      }
    >
      {stats.isError ? (
        <div className="p-4">
          <Notice tone="bad">{errorText(stats.error)}</Notice>
        </div>
      ) : !data ? (
        <Loading size="panel" label="Counting your games" />
      ) : data.games === 0 ? (
        <p className="p-4 text-sm text-ink-faint">Nothing played yet</p>
      ) : (
        <div className="flex items-end gap-5 p-4">
          <p className="shrink-0 text-sm text-ink-dim">
            <span className="block text-3xl font-bold text-highlight">{data.wins}</span>
            won of {data.games} {data.games === 1 ? 'game' : 'games'}
          </p>
          <ol className="grid h-21 min-w-0 grow grid-cols-6 items-end gap-2">
            {months.map((m) => {
              const label = monthLabel(m.month)
              return (
                <li key={m.month} className="text-center text-2xs text-ink-faint">
                  <span className="sr-only">
                    {label}: {m.wins} won of {m.games}
                  </span>
                  <span
                    aria-hidden
                    className="flex flex-col justify-end overflow-hidden rounded-t-xs bg-line-strong"
                    style={{ height: `${Math.max(2, Math.round((m.games / top) * 64))}px` }}
                  >
                    <span className="block bg-chart" style={{ height: m.games ? `${(m.wins / m.games) * 100}%` : 0 }} />
                  </span>
                  <span aria-hidden className="block pt-0.5">
                    {label.slice(0, 3)}
                  </span>
                </li>
              )
            })}
          </ol>
        </div>
      )}
    </Box>
  )
}
