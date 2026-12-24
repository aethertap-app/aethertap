import { ExternalLink, Rss } from 'lucide-react'

import { Loading } from '@/components/aethertap'
import { CardDialog } from '@/components/card-dialog'
import { Notice } from '@/components/layout'
import { StoryPicture, StoryTag } from '@/components/story-parts'
import { StoryText } from '@/components/story-text'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { errorText } from '@/lib/api'
import { agoText } from '@/lib/dates'
import { useStory, useStoryCards, type Story } from '@/lib/news'

/** One story over Home: what the feed sent, the way to the story itself, and the stories either side of
 * it in the list as it is filtered. */
export function StoryWindow({
  id,
  previous,
  next,
  onGo,
  onClose,
}: {
  id: number | null
  previous: number | null
  next: number | null
  onGo: (id: number) => void
  onClose: () => void
}) {
  const story = useStory(id)
  const data = story.data
  const { cards, pending } = useStoryCards(data?.body)
  const step = 'pointer-coarse:min-h-11'
  return (
    <Dialog open={id !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        icon={Rss}
        title={data?.feed ?? 'News'}
        className="h-[min(54rem,calc(100svh-4rem))] sm:max-w-170"
        bodyClassName="gap-0 overflow-hidden p-0 max-md:pb-0"
      >
        {/* A new story starts at its top. It takes focus, so the arrow keys scroll it at once. */}
        <div key={id} tabIndex={0} className="min-h-0 grow overflow-y-auto outline-none">
          {story.isError ? (
            <div className="p-6">
              <Notice tone="bad">{errorText(story.error)}</Notice>
            </div>
          ) : !data ? (
            <Loading size="panel" label="Opening the story" />
          ) : (
            <Told story={data}>
              <StoryText body={data.body} cards={cards} pending={pending} />
            </Told>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-raised/40 px-4 py-3 max-md:pb-[calc(0.75rem+var(--edge-bottom))]">
          <Button
            variant="outline"
            className={step}
            disabled={previous === null}
            onClick={() => previous !== null && onGo(previous)}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            className={step}
            disabled={next === null}
            onClick={() => next !== null && onGo(next)}
          >
            Next
          </Button>
          {data ? (
            <Button asChild className={`ml-auto max-w-full min-w-0 ${step}`}>
              <a href={data.url} target="_blank" rel="noopener noreferrer">
                <span className="truncate">
                  Read<span className="max-sm:sr-only"> on {data.feed}</span>
                </span>
                <ExternalLink />
              </a>
            </Button>
          ) : null}
        </div>
        <CardDialog cards={Object.values(cards)} />
      </DialogContent>
    </Dialog>
  )
}

function Told({ story, children }: { story: Story; children: React.ReactNode }) {
  const by = story.author ? `By ${story.author}, ` : ''
  const when = agoText(story.published_at)
  return (
    <article>
      {story.picture ? <StoryPicture src={story.picture} className="h-62 w-full max-sm:h-48" /> : null}
      <div className="space-y-4 px-10 pt-7 pb-9 max-sm:px-5 max-sm:pt-5">
        <header className="space-y-3">
          <h2 className="text-2xl font-bold tracking-tight text-balance text-ink max-sm:text-xl">{story.title}</h2>
          <p className="text-sm text-ink-dim">
            {by || when.charAt(0).toUpperCase()}
            {by ? when : when.slice(1)}
            {story.satire ? <StoryTag className="ml-2" /> : null}
          </p>
        </header>
        {children}
        {story.full ? null : (
          <p className="rounded-lg bg-raised/60 px-4 py-3 text-sm text-ink-dim">
            {story.feed} sends only the first lines. The whole story is on its page.
          </p>
        )}
      </div>
    </article>
  )
}
