import { ArrowDown, Globe, Layers, Printer } from 'lucide-react'
import { Fragment, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'

import { DeckWaits } from '@/components/app-parts'
import { Choice } from '@/components/choice'
import { Loading } from '@/components/aethertap'
import { Box, Clip, ControlGroup, Notice, Page, PageHeader, Segmented } from '@/components/layout'
import { DeckBar } from '@/components/deck-bar'
import { DeckCover } from '@/components/deck-cover'
import { TagChip, TagFilter, TagsOn } from '@/components/deck-tags'
import { CreateDeck } from '@/components/create-deck'
import { ReceivedPrints } from '@/components/received-prints'
import { PrintQueuePanel } from '@/components/print-queue'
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
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { ScrollArea } from '@/components/ui/scroll-area'
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api, errorText, queryClient } from '@/lib/api'
import { isoDate } from '@/lib/dates'
import {
  DECKS,
  DECK_FILTERS,
  deckKey,
  deckTags,
  formatName,
  shownDecks,
  useDecks,
  useOtherDecks,
  type DeckFilter,
  type DeckOrder,
  type DeckSummary,
} from '@/lib/decks'
import { PRINT_QUEUE, usePrintQueue } from '@/lib/print-queue'
import { PRINTS, usePrints, type PrintSummary } from '@/lib/prints'
import { cn } from '@/lib/utils'

/** The header's two buttons, sharing the width on a phone. */
const HEADER_BUTTON = 'max-md:flex-1 pointer-coarse:min-h-11'

/** What the list draws: the decks shown, each deck's prints, the prints waiting in the queue, the
 * decks ticked, and the order. */
interface ListProps {
  decks: DeckSummary[]
  /** A deck's prints, newest change first. */
  printsOf: (deck: number) => PrintSummary[]
  queued: Set<number>
  ids: Set<number>
  toggle: (id: number) => void
  order: DeckOrder
  flip: () => void
}

/** Decks: the list of decks with their prints, and the print queue beside it on a wide screen, under
 * it otherwise. */
export function DecksPage() {
  const decks = useDecks()
  const prints = usePrints()
  const queue = usePrintQueue()
  const [filter, setFilter] = useState<DeckFilter>('all')
  const [order, setOrder] = useState<DeckOrder>('newest')
  const [ids, setIds] = useState<Set<number>>(new Set())
  const [deleting, setDeleting] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const tags = deckTags(decks.data ?? [])
  // A tag no deck wears any more filters nothing.
  const on = picked.filter((t) => tags.includes(t))
  const shown = shownDecks(decks.data ?? [], filter, order, on)
  // Only decks on the list count: a tick never stays on a deck the filter hides or that is gone.
  const chosen = shown.filter((d) => ids.has(d.id))
  const toggle = (id: number) =>
    setIds((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const stop = () => setIds(new Set())
  const remove = async () => {
    const failed: string[] = []
    for (const d of chosen) {
      try {
        await api(`/api/decks/${d.id}`, { method: 'DELETE' })
        queryClient.removeQueries({ queryKey: deckKey(d.id) })
      } catch {
        failed.push(d.name)
      }
    }
    await queryClient.invalidateQueries({ queryKey: DECKS })
    await queryClient.invalidateQueries({ queryKey: PRINTS })
    // The deleted decks' prints leave the Print queue with them.
    await queryClient.invalidateQueries({ queryKey: PRINT_QUEUE })
    if (failed.length) toast.error(`Not deleted: ${failed.join(', ')}`)
    else toast.success(`Deleted ${chosen.length} ${chosen.length === 1 ? 'deck' : 'decks'}`)
    stop()
  }
  const list: ListProps = {
    decks: shown,
    printsOf: (deck) => prints.data?.filter((p) => p.deck_id === deck) ?? [],
    queued: new Set(queue.data?.map((p) => p.id)),
    ids,
    toggle,
    order,
    flip: () => setOrder((o) => (o === 'newest' ? 'oldest' : 'newest')),
  }
  const pick = (next: string[]) => {
    setPicked(next)
    stop()
  }
  const filters = (
    <div className="flex items-center gap-2 max-md:flex-wrap">
      {tags.length > 0 ? <TagFilter decks={decks.data ?? []} tags={tags} on={on} onChange={pick} /> : null}
      <Segmented
        label="Format"
        fill
        value={filter}
        options={DECK_FILTERS}
        onChange={(v) => {
          setFilter(v)
          stop()
        }}
      />
    </div>
  )
  return (
    <Page>
      <div className={cn('mx-auto max-w-400', chosen.length > 0 && 'pb-20 max-md:pb-36 xl:vh620:pb-0')}>
        <PageHeader title="Decks" icon={Layers}>
          <ControlGroup fill>
            <CreateDeck className={HEADER_BUTTON} />
          </ControlGroup>
        </PageHeader>
        {decks.isError ? (
          <Notice tone="bad">{errorText(decks.error)}</Notice>
        ) : !decks.data ? (
          <Loading label="Opening your decks" />
        ) : (
          <div className="grid items-start gap-4 md:gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
            <div className="min-w-0 space-y-3">
              {decks.data.length > 0 ? <div className="md:hidden">{filters}</div> : null}
              <Box
                title="Your decks"
                icon={Layers}
                count={shown.length}
                aside={decks.data.length > 0 ? <div className="max-md:hidden">{filters}</div> : null}
              >
                <TagsOn on={on} onChange={pick} />
                {shown.length === 0 ? (
                  <p className="p-4 text-sm text-ink-faint">
                    {on.length > 0
                      ? 'No decks with these tags'
                      : filter === 'all'
                        ? 'No decks yet'
                        : `No ${DECK_FILTERS.find((f) => f.value === filter)?.label} decks`}
                  </p>
                ) : (
                  <>
                    {/* The list scrolls inside its box past the height of the screen; on a low window,
                        such as a phone on its side, the page scrolls instead. */}
                    <ScrollArea
                      className="@container max-md:hidden"
                      viewportClassName={
                        on.length > 0 ? 'vh620:max-h-[calc(100svh-14.75rem)]' : 'vh620:max-h-[calc(100svh-11.5rem)]'
                      }
                    >
                      {/* Room under the last row, so the selection bar never stands on it. */}
                      <div className={cn(chosen.length > 0 && 'xl:vh620:pb-12')}>
                        <DeckTable {...list} />
                      </div>
                    </ScrollArea>
                    <DeckList {...list} />
                  </>
                )}
              </Box>
              <div className="pt-1 md:pt-3">
                <OtherDecks />
              </div>
            </div>
            <div className="space-y-4 md:space-y-6">
              <ReceivedPrints />
              <PrintQueuePanel />
            </div>
          </div>
        )}
      </div>
      {chosen.length > 0 ? (
        <DeckBar
          chosen={chosen}
          all={chosen.length === shown.length}
          onAll={() => setIds(chosen.length === shown.length ? new Set() : new Set(shown.map((d) => d.id)))}
          onDelete={() => setDeleting(true)}
          onClear={stop}
        />
      ) : null}
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {chosen.length} {chosen.length === 1 ? 'deck' : 'decks'}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Every print from {chosen.length === 1 ? 'this deck' : 'these decks'} will also be deleted. This cannot be
              undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void remove()}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  )
}

/** A deck's tick box, its hit area 44 px whatever the box's own size. */
function Tick({ deck, ids, toggle }: { deck: DeckSummary } & Pick<ListProps, 'ids' | 'toggle'>) {
  return (
    <Checkbox
      aria-label={`Select ${deck.name}`}
      checked={ids.has(deck.id)}
      onCheckedChange={() => toggle(deck.id)}
      className="relative z-[1] block size-5 cursor-pointer border-ink-faint after:absolute after:-inset-3 after:content-['']"
    />
  )
}

const sheets = (p: PrintSummary) => `${p.sheets} ${p.sheets === 1 ? 'sheet' : 'sheets'}`

function InQueue() {
  return <Badge className="bg-accent-hi px-1.5 py-0 text-2xs">In queue</Badge>
}

/** A deck's tags, small, wrapping. */
function Tags({ deck, className }: { deck: DeckSummary; className?: string }) {
  if (deck.tags.length === 0) return null
  return (
    <span className={cn('flex flex-wrap gap-1', className)}>
      {deck.tags.map((t) => (
        <TagChip key={t} tag={t} />
      ))}
    </span>
  )
}

/** Another user's decks, empty until one is picked. Never everyone's at once. */
function OtherDecks() {
  const decks = useOtherDecks()
  const [user, setUser] = useState('')
  const people = new Map<string, string>()
  for (const d of decks.data ?? []) people.set(String(d.user_id), d.username)
  const theirs = (decks.data ?? []).filter((d) => String(d.user_id) === user)
  const wide = 'hidden @xl:table-cell'
  return (
    <Box
      title="Public decks"
      icon={Globe}
      count={theirs.length || undefined}
      aside={
        people.size > 0 ? (
          <Choice
            label="Whose decks"
            className="w-44 pointer-coarse:h-11!"
            value={people.has(user) ? user : ''}
            none="Pick a player"
            options={[...people].map(([value, label]) => ({ value, label }))}
            onChange={setUser}
          />
        ) : null
      }
    >
      {decks.isError ? (
        <div className="p-4">
          <Notice tone="bad">{errorText(decks.error)}</Notice>
        </div>
      ) : theirs.length === 0 ? (
        <p className="p-4 text-sm text-ink-faint">
          {people.size > 0 || !decks.data ? 'Pick a player to see their decks.' : 'No other player has a deck yet.'}
        </p>
      ) : (
        <div className="@container">
          <table className="w-full text-sm">
            <caption className="sr-only">Decks of {people.get(user)}</caption>
            <TableBody>
              {theirs.map((d) => (
                <TableRow key={d.id} className="relative">
                  <TableCell className="w-full max-w-0 pl-4">
                    <span className="flex min-w-0 items-center gap-3">
                      <DeckCover deck={d} className="h-10 w-14" />
                      <span className="min-w-0">
                        <Link to={`/decks/${d.id}`} className={cn('block font-medium text-ink', OPENS)}>
                          <Clip>{d.name}</Clip>
                        </Link>
                        <span className="block truncate text-2xs text-ink-faint @xl:hidden">
                          {[d.author, d.format ? formatName(d.format) : '', isoDate(d.updated_at)]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className={cn(wide, 'text-ink-dim')}>{d.author}</TableCell>
                  <TableCell className={cn(wide, 'text-ink-dim')}>{formatName(d.format)}</TableCell>
                  <TableCell className="text-right font-medium text-highlight max-md:pr-4">{d.cards}</TableCell>
                  <TableCell className={cn(wide, 'pr-4 pl-4 text-right text-ink-faint')}>
                    {isoDate(d.updated_at)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </table>
        </div>
      )}
    </Box>
  )
}

/** A link whose hit area is its whole row. */
const OPENS =
  "outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"

/** The list from 768 px. The whole row opens the deck or the print; the tick box stands over it. Where
 * the box is narrow, Author and Prints fold into the small line under the name. */
function DeckTable({ decks, printsOf, queued, ids, toggle, order, flip }: ListProps) {
  const head = 'h-9 px-2 text-2xs tracking-wide text-ink-faint uppercase'
  const wide = 'hidden @3xl:table-cell'
  const tagged = decks.some((d) => d.tags.length > 0)
  const wider = 'hidden @4xl:table-cell'
  return (
    <table className="w-full text-sm">
      <TableHeader className="sticky top-0 z-[2] bg-surface shadow-[inset_0_-1px_0_var(--color-line)]">
        <TableRow className="border-0 hover:bg-transparent">
          <TableHead className={cn(head, 'w-12')}>
            <span className="sr-only">Select</span>
          </TableHead>
          <TableHead className={cn(head, 'w-full')}>Name</TableHead>
          {tagged ? <TableHead className={cn(head, wider)}>Tags</TableHead> : null}
          <TableHead className={cn(head, wide)}>Author</TableHead>
          <TableHead className={head}>Format</TableHead>
          <TableHead className={cn(head, 'text-right')}>Cards</TableHead>
          <TableHead className={cn(head, wide, 'text-right')}>Prints</TableHead>
          <TableHead
            aria-sort={order === 'newest' ? 'descending' : 'ascending'}
            className={cn(head, 'pr-4 pl-4 text-right')}
          >
            <button
              type="button"
              onClick={flip}
              className="relative inline-flex items-center gap-1 text-ink uppercase after:absolute after:-inset-x-3 after:-inset-y-2 after:content-[''] hover:text-accent-hi"
            >
              Changed
              <ArrowDown
                aria-hidden
                className={cn(
                  'size-3 transition-transform motion-reduce:transition-none',
                  order === 'oldest' && 'rotate-180',
                )}
              />
            </button>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {decks.map((d) => {
          const printed = printsOf(d.id)
          return (
            <Fragment key={d.id}>
              <TableRow
                data-state={ids.has(d.id) ? 'selected' : undefined}
                className={cn('relative data-[state=selected]:bg-accent/12', printed.length > 0 && 'border-b-0')}
              >
                <TableCell className="pl-4">
                  <Tick deck={d} ids={ids} toggle={toggle} />
                </TableCell>
                <TableCell className="w-full max-w-0">
                  <span className="flex min-w-0 items-center gap-3">
                    <DeckCover deck={d} className="h-10 w-14" />
                    <span className="min-w-0">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Link to={`/decks/${d.id}`} className={cn('min-w-0 font-medium text-ink', OPENS)}>
                          <Clip>{d.name}</Clip>
                        </Link>
                      </span>
                      <span className="block truncate text-2xs text-ink-faint @3xl:hidden">
                        {d.author}
                        {printed.length > 0 ? ` · ${printed.length} ${printed.length === 1 ? 'print' : 'prints'}` : ''}
                      </span>
                      <Tags deck={d} className="mt-1 @4xl:hidden" />
                    </span>
                  </span>
                </TableCell>
                {tagged ? (
                  <TableCell className={cn(wider, 'whitespace-normal')}>
                    <Tags deck={d} className="w-44" />
                  </TableCell>
                ) : null}
                <TableCell className={cn(wide, 'text-ink-dim')}>{d.author}</TableCell>
                <TableCell className="text-ink-dim">
                  {formatName(d.format)}
                  <DeckWaits deck={d.id} />
                </TableCell>
                <TableCell className="text-right font-medium text-highlight">{d.cards}</TableCell>
                <TableCell className={cn(wide, 'text-right font-medium text-highlight')}>
                  {printed.length || ''}
                </TableCell>
                <TableCell className="pr-4 pl-4 text-right text-ink-faint">{isoDate(d.updated_at)}</TableCell>
              </TableRow>
              {printed.map((p, i) => (
                <TableRow
                  key={`print-${p.id}`}
                  className={cn('relative text-xs pointer-coarse:h-11', i < printed.length - 1 && 'border-b-0')}
                >
                  <TableCell />
                  <TableCell className="w-full max-w-0 pl-19">
                    <span className="flex min-w-0 items-center gap-2">
                      <Printer className="size-3.5 shrink-0 text-ink-faint" aria-hidden />
                      <Link to={`/prints/${p.id}`} className={cn('min-w-0 text-ink', OPENS)}>
                        <Clip>{p.name}</Clip>
                      </Link>
                      {queued.has(p.id) ? <InQueue /> : null}
                    </span>
                  </TableCell>
                  {tagged ? <TableCell className={wider} /> : null}
                  <TableCell className={wide} />
                  <TableCell className="text-ink-faint">
                    <span className="@3xl:hidden">{sheets(p)}</span>
                  </TableCell>
                  <TableCell className="text-right text-ink-faint">{p.cards}</TableCell>
                  <TableCell className={cn(wide, 'text-right text-ink-faint')}>{sheets(p)}</TableCell>
                  <TableCell className="pr-4 pl-4 text-right text-ink-faint">{isoDate(p.updated_at)}</TableCell>
                </TableRow>
              ))}
            </Fragment>
          )
        })}
      </TableBody>
    </table>
  )
}

/** The list on a phone: one row a deck, its prints as rows of their own under it. The page scrolls, not
 * the list. */
function DeckList({ decks, printsOf, queued, ids, toggle, order, flip }: ListProps) {
  return (
    <div className="md:hidden">
      <button
        type="button"
        onClick={flip}
        className="flex min-h-11 w-full items-center justify-end gap-1 border-b border-line px-4 text-xs text-ink-dim"
      >
        {order === 'newest' ? 'Newest change first' : 'Oldest change first'}
        <ArrowDown
          aria-hidden
          className={cn(
            'size-3 transition-transform motion-reduce:transition-none',
            order === 'oldest' && 'rotate-180',
          )}
        />
      </button>
      <ul className="divide-y divide-line">
        {decks.map((d) => {
          const printed = printsOf(d.id)
          return (
            <li key={d.id}>
              <div className={cn('flex items-center pr-4', ids.has(d.id) && 'bg-accent/12')}>
                <span className="grid h-15 w-12 shrink-0 place-items-center">
                  <Tick deck={d} ids={ids} toggle={toggle} />
                </span>
                <Link
                  to={`/decks/${d.id}`}
                  className="flex min-h-15 min-w-0 grow items-center gap-3 rounded-md py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <DeckCover deck={d} className="h-10 w-14" />
                  <span className="min-w-0 grow">
                    <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-ink">
                      <span className="truncate">{d.name}</span>
                    </span>
                    <span className="block truncate text-2xs text-ink-faint">
                      {[d.author, d.format ? formatName(d.format) : '', isoDate(d.updated_at)]
                        .filter(Boolean)
                        .join(' · ')}
                      <DeckWaits deck={d.id} />
                    </span>
                    <Tags deck={d} className="mt-1" />
                  </span>
                  <span className="text-sm font-medium text-highlight">{d.cards}</span>
                </Link>
              </div>
              {printed.length > 0 ? (
                <ul className="space-y-1 pr-3 pb-2.5 pl-12">
                  {printed.map((p) => (
                    <li key={p.id}>
                      <Link
                        to={`/prints/${p.id}`}
                        className="flex min-h-11 items-center gap-2 rounded-lg bg-ground px-3 text-xs text-ink outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-raised"
                      >
                        <Printer className="size-3.5 shrink-0 text-ink-faint" aria-hidden />
                        <span className="min-w-0 grow truncate">{p.name}</span>
                        {queued.has(p.id) ? <InQueue /> : null}
                        <span className="shrink-0 text-2xs text-ink-faint">{sheets(p)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
