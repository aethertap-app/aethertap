/** The Print queue on Decks and on Home: the queued prints, oldest added first, each with its deck, its
 * state and a Remove, and one button exporting the whole queue as one PDF per print. Decks shows every
 * print; on Home, `brief`, the first three, the rest folded under them. */

import { ChevronDown, FileDown, Monitor, Printer, X } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'

import { Loading } from '@/components/aethertap'
import { Box, Tip } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { ScrollArea } from '@/components/ui/scroll-area'
import { errorText } from '@/lib/api'
import { useDecks } from '@/lib/decks'
import { canExport } from '@/lib/exporting'
import {
  SHOWN,
  cancelQueue,
  exportPrints,
  foldQueue,
  getQueueRun,
  subscribeQueueRun,
  usePrintQueue,
  useRemoveFromQueue,
  type QueuePrint,
  type QueueRun,
} from '@/lib/print-queue'
import { usePrints, type PrintSummary } from '@/lib/prints'
import { cn } from '@/lib/utils'

export function PrintQueuePanel({ brief = false }: { brief?: boolean }) {
  const queue = usePrintQueue()
  const decks = useDecks()
  const prints = usePrints()
  // The run lives outside React; the same read serves the server render.
  const run = useSyncExternalStore(subscribeQueueRun, getQueueRun, getQueueRun)
  const [open, setOpen] = useState(false)
  const queued = queue.data ?? []
  const { shown, folded } = brief ? foldQueue(queued, run) : { shown: queued, folded: [] }
  const summary = (id: number) => prints.data?.find((p) => p.id === id)
  const row = (p: QueuePrint) => (
    <QueueRow
      key={p.id}
      print={p}
      run={run}
      deck={decks.data?.find((d) => d.id === p.deck_id)?.name ?? null}
      summary={brief ? summary(p.id) : undefined}
    />
  )
  return (
    <Box title="Print queue" icon={Printer} count={queued.length}>
      {queue.isError ? (
        <p className="p-4 text-sm text-ink-faint">{errorText(queue.error)}</p>
      ) : queue.data === undefined ? (
        // While it is read, the panel does not say the queue is empty: prints may be waiting.
        <Loading size="panel" label="Reading the queue" />
      ) : queued.length === 0 ? (
        <p className="p-4 text-sm text-ink-faint">Nothing in the queue. Add a print from its page.</p>
      ) : (
        <ul className="divide-y divide-line">{shown.map(row)}</ul>
      )}
      {folded.length > 0 ? (
        <>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="flex min-h-11 w-full cursor-pointer items-center justify-between border-t border-line px-4 text-sm font-medium text-accent-hi outline-none hover:bg-raised/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {folded.length} more{run?.active ? ' waiting' : ''}
            <ChevronDown
              aria-hidden
              className={cn('size-4 transition-transform motion-reduce:transition-none', open && 'rotate-180')}
            />
          </button>
          {open ? (
            <ScrollArea viewportClassName="max-h-96" className="border-t border-line">
              <ul className="divide-y divide-line">{folded.map(row)}</ul>
            </ScrollArea>
          ) : null}
        </>
      ) : null}
      {queued.length > 0 || run?.active ? (
        <div className="space-y-2.5 border-t border-line p-3">
          {brief ? <QueueFigures queued={queued} run={run} summary={summary} /> : null}
          {canExport ? (
            <Button
              variant="outline"
              className="w-full pointer-coarse:min-h-11"
              busy={run?.active}
              // A run that ended with prints left, a cancel among them or one it could not read,
              // never says Exported: nothing says the files were saved.
              failed={run !== null && run.done < run.total}
              busyLabel="Exporting…"
              doneLabel="Exported"
              onClick={() => {
                // The queue could not be read: the run stops and the owner is told, rather than
                // the error going unhandled.
                void exportPrints(queued, true).catch((error) => toast.error(errorText(error)))
              }}
            >
              <FileDown />
              Export queue
            </Button>
          ) : (
            <div className="px-1">
              <DesktopOnly />
            </div>
          )}
          {run?.active ? (
            // A cancel is not a failure: the print being done and those after it stay queued.
            <Button variant="outline" className="w-full pointer-coarse:min-h-11" onClick={() => cancelQueue()}>
              Cancel
            </Button>
          ) : null}
        </div>
      ) : null}
    </Box>
  )
}

/** The line over Home's Export queue: what the whole queue comes to, or how far the export is. */
function QueueFigures({
  queued,
  run,
  summary,
}: {
  queued: QueuePrint[]
  run: QueueRun | null
  summary: (id: number) => PrintSummary | undefined
}) {
  if (run?.active) {
    const stopped = Object.keys(run.stopped).length
    return (
      <p role="status" className="px-1 text-xs text-ink-dim">
        {run.done} of {run.total} done{stopped > 0 ? `, ${stopped} stopped` : ''}
      </p>
    )
  }
  if (queued.length <= SHOWN) return null
  const sheets = queued.reduce((n, p) => n + (summary(p.id)?.sheets ?? 0), 0)
  const bare = queued.filter((p) => (summary(p.id)?.no_art ?? 0) > 0).length
  return (
    <div className="px-1 text-xs text-ink-dim">
      <p>
        {queued.length} prints, {sheets} sheets
      </p>
      {bare > 0 ? (
        <p className="text-wait">
          {bare} {bare === 1 ? 'print has' : 'prints have'} cards with no art
        </p>
      ) : null}
    </div>
  )
}

/** One queued print: its name and deck, what it waits for or how far it is, and Remove. On Home it also
 * says its sheets and the cards an export would stop on. */
function QueueRow({
  print: p,
  run,
  deck,
  summary,
}: {
  print: QueuePrint
  run: QueueRun | null
  deck: string | null
  summary?: PrintSummary
}) {
  const remove = useRemoveFromQueue()
  const now = run?.active && run.current?.id === p.id ? run.current : null
  const error = run?.stopped[p.id]
  const sheets = summary ? `${summary.sheets} ${summary.sheets === 1 ? 'sheet' : 'sheets'}` : null
  const under = [p.from ? `From ${p.from}` : deck, sheets].filter(Boolean).join(', ')
  const bare = summary?.no_art ?? 0
  return (
    // An added print drops in.
    <li className="popin space-y-1.5 py-2.5 pr-2 pl-4">
      <div className="flex items-center gap-2">
        <span className="min-w-0 grow">
          <Link
            to={`/prints/${p.id}`}
            className="group block rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-1"
          >
            <span className="block truncate text-sm font-medium text-ink group-hover:underline">{p.name}</span>
            {under ? <span className="block truncate text-2xs text-ink-faint">{under}</span> : null}
          </Link>
        </span>
        <Tip content="Remove from the queue" tapThrough>
          <Button
            size="icon"
            variant="ghost"
            className="text-ink-faint hover:text-ink pointer-coarse:size-11"
            aria-label={`Remove ${p.name} from the queue`}
            onClick={() => remove.mutate(p.id)}
          >
            <X />
          </Button>
        </Tip>
      </div>
      <div className="pr-2 text-xs">
        {now ? (
          <>
            <p className="text-ink-dim">{now.text}</p>
            <Progress className="mt-1.5" value={Math.round(now.fraction * 100)} aria-label={`Exporting ${p.name}`} />
          </>
        ) : error ? (
          <StoppedReason text={error} />
        ) : bare > 0 ? (
          <p className="text-wait">
            {bare} {bare === 1 ? 'card has' : 'cards have'} no art to print
          </p>
        ) : (
          <p className="text-ink-faint">Waiting</p>
        )}
      </div>
    </li>
  )
}

/** What a phone, a tablet and the Android app show in place of an export button. */
export function DesktopOnly() {
  return (
    <p className="flex items-center gap-2.5 py-1 text-sm text-ink-dim">
      <Monitor aria-hidden className="size-4 shrink-0" />
      Exporting is only available on desktop.
    </p>
  )
}

/** Why an export stopped. "No art to print for: a; b" lists each card on its own line, the lines
 * rising in 70 ms apart (Export stopped): no shake, no red flash. The names are cut apart at "; ",
 * which no card name holds. */
export function StoppedReason({ text, className }: { text: string; className?: string }) {
  const [head, list] = text.split(/:\s(.+)/s)
  const names = list ? list.split('; ') : []
  return (
    <span className={`block text-bad ${className ?? ''}`}>
      <span className="rise block">{names.length ? `${head}:` : text}</span>
      {names.map((n, i) => (
        <span key={i} className="rise block pl-2" style={{ '--i': i + 1, '--step': '70ms' } as React.CSSProperties}>
          {n}
        </span>
      ))}
    </span>
  )
}
