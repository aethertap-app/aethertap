import { Plus, Rss, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { Loading } from '@/components/aethertap'
import { Box, Notice } from '@/components/layout'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { toast } from 'sonner'
import { errorText } from '@/lib/api'
import { agoText } from '@/lib/dates'
import { KNOWN_FEEDS, useAddFeed, useFeeds, useRemoveFeed, useSwitchFeed, type Feed } from '@/lib/news'
import { cn } from '@/lib/utils'

/** The feeds News on Home is read from, the admin's alone to change. */
export function NewsFeeds() {
  const feeds = useFeeds()
  const add = useAddFeed()
  const remove = useRemoveFeed()
  const [url, setUrl] = useState('')
  const [removing, setRemoving] = useState<Feed | null>(null)
  const list = feeds.data ?? []
  const offered = KNOWN_FEEDS.filter((k) => !list.some((f) => f.url === k.url))
  const send = (address: string) => add.mutate(address, { onSuccess: () => setUrl('') })
  return (
    <Box title="News feeds" icon={Rss} count={list.length || undefined}>
      {feeds.isError ? (
        <div className="p-4">
          <Notice tone="bad">{errorText(feeds.error)}</Notice>
        </div>
      ) : !feeds.data ? (
        <Loading size="panel" label="Opening the feeds" />
      ) : list.length === 0 ? (
        <p className="px-4 py-5 text-sm text-ink-dim md:px-6">
          No feeds yet. News on Home stays empty until you add one.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {list.map((f) => (
            <FeedRow key={f.id} feed={f} onRemove={() => setRemoving(f)} />
          ))}
        </ul>
      )}
      <div className="space-y-5 border-t border-line px-4 py-5 md:px-6">
        <form
          className="space-y-2.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (url.trim() && !add.isPending) send(url.trim())
          }}
        >
          <div>
            <label htmlFor="feed-url" className="text-sm font-medium text-ink">
              Add a feed
            </label>
            <p className="text-xs text-ink-dim">
              The address of an RSS or Atom feed. It is read once before it is added, and its name comes from the feed.
            </p>
          </div>
          <div className="flex max-w-xl gap-2 max-sm:flex-col">
            <Input
              id="feed-url"
              type="url"
              required
              autoComplete="off"
              spellCheck={false}
              placeholder="https://example.com/feed"
              className="max-md:text-base pointer-coarse:min-h-11"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <Button
              type="submit"
              className="pointer-coarse:min-h-11"
              disabled={!url.trim()}
              busy={add.isPending}
              failed={add.isError}
              busyLabel="Reading"
              doneLabel="Added"
            >
              <Plus />
              Add feed
            </Button>
          </div>
          {add.isError ? (
            <p role="alert" className="text-sm text-bad">
              {errorText(add.error)}
            </p>
          ) : null}
        </form>
        {offered.length > 0 ? (
          <div className="space-y-2">
            <p className="text-xs text-ink-dim">Magic sites with a working feed</p>
            <div className="flex flex-wrap gap-2">
              {offered.map((k) => (
                <Button
                  key={k.url}
                  type="button"
                  size="sm"
                  variant="outline"
                  className="pointer-coarse:min-h-11"
                  disabled={add.isPending}
                  onClick={() => send(k.url)}
                >
                  <Plus />
                  {k.name}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>Its stories go from Home. You can add it again later.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() =>
                removing && remove.mutate(removing.id, { onError: (error) => toast.error(errorText(error)) })
              }
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Box>
  )
}

/** What a feed's row says of its last read. */
function feedState(f: Feed): string {
  if (!f.enabled) return 'Off'
  if (f.error) return f.error
  const stories = `${f.stories} ${f.stories === 1 ? 'story' : 'stories'}`
  const read = f.read_at ? `${stories}, read ${agoText(f.read_at)}` : 'Not read yet'
  return f.read_at && f.stories > 0 && !f.full ? `${read}. First lines only` : read
}

function FeedRow({ feed, onRemove }: { feed: Feed; onRemove: () => void }) {
  const change = useSwitchFeed()
  // The switch moves at once; a refusal puts it back.
  const on = change.isPending ? change.variables.enabled : feed.enabled
  return (
    <li className="flex items-center gap-x-4 gap-y-1 px-4 py-3 max-md:flex-wrap md:px-6">
      <div className="min-w-0 grow basis-0">
        <p className={cn('text-sm font-medium', on ? 'text-ink' : 'text-ink-dim')}>{feed.name}</p>
        <p className="text-xs break-all text-ink-faint">{feed.url}</p>
      </div>
      <p
        className={cn(
          'w-52 shrink-0 text-xs max-md:order-last max-md:w-full',
          feed.enabled && feed.error ? 'text-bad' : 'text-ink-dim',
        )}
      >
        {feedState(feed)}
      </p>
      <Switch
        aria-label={`Show ${feed.name}`}
        checked={on}
        onCheckedChange={(enabled) =>
          change.mutate({ id: feed.id, enabled }, { onError: (error) => toast.error(errorText(error)) })
        }
        className="relative after:absolute after:-inset-3 after:content-['']"
      />
      <Button
        size="icon"
        variant="ghost"
        className="text-ink-faint hover:text-bad pointer-coarse:size-11"
        aria-label={`Remove ${feed.name}`}
        onClick={onRemove}
      >
        <Trash2 />
      </Button>
    </li>
  )
}
