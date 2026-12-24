/** The prints other users sent: one waiting opens to look at and accept or refuse, one accepted can be
 * queued again or deleted. The panel is there only while there is something in it. */

import { Check, ChevronRight, Inbox, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'

import { Loading } from '@/components/aethertap'
import { Box, Notice, Tip } from '@/components/layout'
import { SheetView } from '@/components/sheet-view'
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
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { errorText } from '@/lib/api'
import { isoDate } from '@/lib/dates'
import { usePrint } from '@/lib/prints'
import { senderName, useReceivedAction, useReceivedPrints, type ReceivedPrint } from '@/lib/received'
import { layout } from '@/lib/sheet'

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

export function ReceivedPrints() {
  const list = useReceivedPrints().data ?? []
  const [open, setOpen] = useState<number | null>(null)
  const shown = list.find((p) => p.id === open && p.waiting)
  if (list.length === 0) return null
  return (
    <Box title="Received prints" icon={Inbox} count={list.length}>
      <ul className="divide-y divide-line">
        {list.map((p) => (
          <li key={p.id}>{p.waiting ? <Waiting print={p} onOpen={() => setOpen(p.id)} /> : <Accepted print={p} />}</li>
        ))}
      </ul>
      <Dialog open={Boolean(shown)} onOpenChange={(next) => !next && setOpen(null)}>
        {shown ? (
          <DialogContent icon={Inbox} title="Print sent to you" className="sm:max-w-3xl">
            <Answer print={shown} onDone={() => setOpen(null)} />
          </DialogContent>
        ) : null}
      </Dialog>
    </Box>
  )
}

function Waiting({ print: p, onOpen }: { print: ReceivedPrint; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-14 w-full items-center gap-2.5 bg-highlight/7 px-4 py-2.5 text-left outline-none hover:bg-highlight/12 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span className="min-w-0 grow">
        <span className="block truncate text-sm font-semibold text-ink">{p.name}</span>
        <span className="block truncate text-xs text-ink-faint">
          From {senderName(p.from)}, {plural(p.sheets, 'sheet')}
        </span>
      </span>
      <span className="text-xs font-semibold text-highlight">New</span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-highlight" />
    </button>
  )
}

function Accepted({ print: p }: { print: ReceivedPrint }) {
  const queue = useReceivedAction('queue')
  const remove = useReceivedAction('remove')
  const [deleting, setDeleting] = useState(false)
  return (
    <div className="flex items-center gap-1 py-2 pr-2 pl-4">
      <Link
        to={`/prints/${p.id}`}
        className="group min-w-0 grow rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-1"
      >
        <span className="block truncate text-sm font-medium text-ink group-hover:underline">{p.name}</span>
        <span className="block text-xs break-words text-ink-faint">
          From {senderName(p.from)}
          {p.exported_at ? (
            <>
              , exported <span className="whitespace-nowrap">{isoDate(p.exported_at)}</span>
            </>
          ) : null}
        </span>
      </Link>
      <Button
        variant="outline"
        size="sm"
        className="shrink-0 pointer-coarse:min-h-11"
        disabled={p.queued}
        busy={queue.isPending}
        failed={queue.isError}
        busyLabel="Adding"
        onClick={() => queue.mutate(p.id)}
      >
        {p.queued ? 'In the queue' : 'Queue'}
      </Button>
      <Tip content="Delete" tapThrough>
        <Button
          size="icon"
          variant="ghost"
          className="shrink-0 text-ink-faint hover:text-ink pointer-coarse:size-11"
          aria-label={`Delete ${p.name}`}
          onClick={() => setDeleting(true)}
        >
          <Trash2 />
        </Button>
      </Tip>
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {p.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The print {senderName(p.from)} sent you goes; theirs stays. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => remove.mutate(p.id)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/** The print as it will come out, what it is, and the answer to it. */
function Answer({ print: p, onDone }: { print: ReceivedPrint; onDone: () => void }) {
  const print = usePrint(p.id)
  const accept = useReceivedAction('accept')
  const refuse = useReceivedAction('refuse')
  const geo = print.data ? layout(print.data.sheet) : null
  const info = [
    ['Preset', p.preset ?? 'None'],
    ['DPI', String(p.dpi)],
    ['Sheets', String(p.sheets)],
    ['Cards', String(p.cards)],
  ]
  return (
    <div className="grid gap-6 md:grid-cols-[18.75rem_minmax(0,1fr)]">
      <div className="max-h-[70svh] space-y-4 overflow-y-auto max-md:order-last max-md:max-h-none">
        {print.isError ? (
          <Notice tone="bad">{errorText(print.error)}</Notice>
        ) : !print.data || !geo ? (
          <Loading size="panel" label="Opening the print" className="min-h-72" />
        ) : (
          Array.from({ length: p.sheets }, (_, i) => (
            <SheetView
              key={i}
              print={print.data}
              sheet={print.data.sheet}
              geo={geo}
              page={i}
              pages={p.sheets}
              zoom={1}
              readOnly
            />
          ))
        )}
      </div>
      <div className="space-y-5">
        <div>
          <h3 className="text-lg font-semibold break-words">{p.name}</h3>
          <p className="text-sm text-ink-faint">
            From {senderName(p.from)}, {isoDate(p.sent_at)}
          </p>
        </div>
        <dl className="space-y-1.5 text-sm">
          {info.map(([name, value]) => (
            <div key={name} className="flex justify-between gap-4">
              <dt className="text-ink-faint">{name}</dt>
              <dd className="min-w-0 truncate text-ink">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="flex gap-2">
          <Button
            className="h-10 flex-1 pointer-coarse:h-11"
            disabled={refuse.isPending}
            busy={accept.isPending}
            failed={accept.isError}
            busyLabel="Accepting"
            onClick={() =>
              accept.mutate(p.id, {
                onSuccess: () => {
                  toast.success(`${p.name} is in your print queue`)
                  onDone()
                },
              })
            }
          >
            <Check />
            Accept
          </Button>
          <Button
            variant="outline"
            className="h-10 flex-1 pointer-coarse:h-11"
            disabled={accept.isPending}
            busy={refuse.isPending}
            failed={refuse.isError}
            busyLabel="Refusing"
            onClick={() => refuse.mutate(p.id, { onSuccess: onDone })}
          >
            Refuse
          </Button>
        </div>
      </div>
    </div>
  )
}
