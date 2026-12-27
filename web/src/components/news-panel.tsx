import { Rss } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import { Loading, Mark } from '@/components/aethertap'
import { Box, Notice } from '@/components/layout'
import { StoryPicture, StoryTag } from '@/components/story-parts'
import { StoryWindow } from '@/components/story-window'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useIsMobile } from '@/hooks/use-mobile'
import { useAddressWindow } from '@/lib/address-window'
import { errorText, useMe } from '@/lib/api'
import { agoText } from '@/lib/dates'
import { useNews, type News, type StorySummary } from '@/lib/news'
import { cn } from '@/lib/utils'

const FEEDS_PAGE = '/settings?tab=news'

/** News on Home: the newest story with its picture, the next ones as a list, and one outlet alone when
 * asked. Before any feed is added it says so, and takes the admin to where they are. */
export function NewsPanel({ className }: { className?: string }) {
  const news = useNews()
  const admin = useMe().data?.is_admin ?? false
  const data = news.data
  return (
    <Box
      title="News"
      icon={Rss}
      className={className}
      aside={
        admin ? (
          <Link
            to={FEEDS_PAGE}
            className="flex min-h-7 items-center rounded-md px-1 text-xs font-medium text-accent-hi outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
          >
            Feeds
          </Link>
        ) : null
      }
    >
      {news.isError && !data ? (
        <div className="p-4">
          <Notice tone="bad">{errorText(news.error)}</Notice>
        </div>
      ) : !data ? (
        <Loading size="panel" label="Opening the news" />
      ) : data.feeds.length === 0 ? (
        <NoFeeds admin={admin} />
      ) : (
        <Stories news={data} />
      )}
    </Box>
  )
}

/** The list's outline behind the words, so the panel keeps its shape while it has nothing to show. */
const OUTLINE = ['72%', '58%', '66%', '49%', '70%', '54%', '63%', '45%', '60%']

function NoFeeds({ admin }: { admin: boolean }) {
  const bar = 'block rounded bg-raised'
  return (
    <div className="relative min-h-105 grow overflow-hidden">
      <div aria-hidden className="absolute inset-0">
        <div className="flex gap-5">
          <span className="h-51 w-75 shrink-0 bg-raised max-sm:w-1/2" />
          <span className="flex grow flex-col justify-center gap-3.5 pr-5">
            <span className={cn(bar, 'h-5 w-3/4')} />
            <span className={cn(bar, 'h-3 w-11/12')} />
            <span className={cn(bar, 'h-2.5 w-1/3')} />
          </span>
        </div>
        {OUTLINE.map((width, i) => (
          <div key={i} className="flex h-13 items-center gap-4 border-t border-line px-5">
            <span className="grow">
              <span className={cn(bar, 'h-3')} style={{ width }} />
            </span>
            <span className={cn(bar, 'h-2.5 w-28 max-sm:hidden')} />
            <span className={cn(bar, 'h-2.5 w-15')} />
          </div>
        ))}
      </div>
      <div className="absolute inset-0 grid place-items-center bg-radial-[closest-side] from-surface from-45% to-surface/35 p-6 max-sm:bg-surface/85">
        <div className="flex max-w-90 flex-col items-center gap-2 text-center">
          <Mark className="size-16 text-ink-faint" />
          <p className="mt-3 text-lg font-semibold text-ink">No news feeds yet</p>
          <p className="text-sm text-balance text-ink-dim">
            {admin
              ? 'Add the Magic sites you read, and their stories show here.'
              : 'An admin can add Magic sites in Settings, and their stories show here.'}
          </p>
          {admin ? (
            <Button asChild className="mt-2 pointer-coarse:min-h-11">
              <Link to={FEEDS_PAGE}>
                <Rss />
                Add feeds
              </Link>
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function Stories({ news }: { news: News }) {
  const [feed, setFeed] = useState('all')
  const [all, setAll] = useState(false)
  const win = useAddressWindow('story')
  const phone = useIsMobile()
  // A feed turned off while it was picked filters nothing.
  const picked = news.feeds.some((f) => String(f.id) === feed) ? feed : 'all'
  const stories = news.stories.filter((s) => picked === 'all' || String(s.feed_id) === picked)
  const [lead, ...rest] = stories
  const short = phone ? 4 : 8
  const shown = all ? rest : rest.slice(0, short)
  const open = Number(win.value) || null
  const at = stories.findIndex((s) => s.id === open)
  /** The open story is in the address, so the back button closes it. Opening or closing a story
   * leaves any card behind it. */
  const dropCard = (p: URLSearchParams) => p.delete('card')
  const go = (id: number) => win.open(String(id), dropCard)
  return (
    <>
      {news.feeds.length > 1 ? (
        <ToggleGroup
          type="single"
          aria-label="Outlet"
          value={picked}
          onValueChange={(v) => {
            if (!v) return
            setFeed(v)
            setAll(false)
          }}
          className="flex w-full flex-wrap justify-start gap-1.5 rounded-none border-b border-line px-4 py-3"
        >
          {[{ id: 'all', name: 'All' }, ...news.feeds].map((f) => (
            <ToggleGroupItem
              key={f.id}
              value={String(f.id)}
              className="h-8 flex-none rounded-md! border border-line-strong px-3 text-xs text-ink-dim data-[state=on]:border-accent data-[state=on]:bg-accent/20 data-[state=on]:text-ink pointer-coarse:min-h-11"
            >
              <span className="max-w-48 truncate">{f.name}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      ) : null}
      {lead ? (
        <>
          {/* The key gives the lead its own picture each time: one that failed must not hide the
              next story's. */}
          <Lead key={lead.id} story={lead} onOpen={() => go(lead.id)} />
          <ul className="divide-y divide-line">
            {shown.map((s) => (
              <li key={s.id}>
                <Headline story={s} onOpen={() => go(s.id)} />
              </li>
            ))}
          </ul>
        </>
      ) : news.reading ? (
        <Loading size="panel" label="Reading the feeds" />
      ) : (
        <p className="p-4 text-sm text-ink-faint">No stories yet</p>
      )}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-x-4 border-t border-line px-4 py-2 text-xs text-ink-faint">
        <p className="py-1.5">
          {news.read_at
            ? `Read from ${news.feeds.length} ${news.feeds.length === 1 ? 'feed' : 'feeds'}, ${agoText(news.read_at)}`
            : 'Not read yet'}
          {news.failed.length > 0 ? <span className="text-wait">. Could not read {news.failed.join(', ')}</span> : null}
        </p>
        {rest.length > short ? (
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll(!all)}
            className="rounded-md py-1.5 font-medium text-accent-hi outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
          >
            {all ? 'Fewer stories' : `All ${stories.length} stories`}
          </button>
        ) : null}
      </div>
      <StoryWindow
        id={open}
        previous={stories[at - 1]?.id ?? null}
        next={at < 0 ? null : (stories[at + 1]?.id ?? null)}
        onGo={(id) => win.swap(String(id), dropCard)}
        onClose={() => win.close(dropCard)}
      />
    </>
  )
}

const OPENS =
  'w-full cursor-pointer text-left outline-none transition-colors hover:bg-raised/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'

/** The newest story, large. Without a picture it is its words alone. */
function Lead({ story, onOpen }: { story: StorySummary; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className={cn(OPENS, 'flex border-b border-line max-sm:flex-col')}>
      {story.picture ? (
        <StoryPicture
          src={story.picture}
          className="min-h-51 w-2/5 max-w-80 shrink-0 max-sm:w-full max-sm:max-w-none"
        />
      ) : null}
      <span className="flex min-w-0 grow flex-col justify-center gap-2 p-5 max-sm:p-4">
        <span className="text-xl font-semibold tracking-tight text-balance text-ink max-sm:text-lg">
          <span className="mr-2">{story.title}</span>
          {story.satire ? <StoryTag /> : null}
        </span>
        {story.excerpt ? <span className="line-clamp-2 text-sm text-ink-dim">{story.excerpt}</span> : null}
        <span className="text-xs text-ink-faint">
          {story.feed}, {agoText(story.published_at)}
        </span>
      </span>
    </button>
  )
}

/** One story of the list: a row with its outlet and time in columns, under the title where it is narrow. */
function Headline({ story, onOpen }: { story: StorySummary; onOpen: () => void }) {
  const ago = agoText(story.published_at)
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(OPENS, 'flex items-baseline gap-4 px-5 py-3.5 max-sm:block max-sm:px-4')}
    >
      <span className="block min-w-0 grow text-base font-medium text-ink">
        <span className="mr-2">{story.title}</span>
        {story.satire ? <StoryTag /> : null}
      </span>
      <span className="w-34 shrink-0 truncate text-xs text-ink-dim max-sm:hidden">{story.feed}</span>
      <span className="w-22 shrink-0 text-xs text-ink-faint first-letter:uppercase max-sm:hidden">{ago}</span>
      <span className="block pt-0.5 text-xs text-ink-faint sm:hidden">
        {story.feed}, {ago}
      </span>
    </button>
  )
}
