/** The exports of a print, over its panels: what can be done with the print, its DPI, and the cards
 * a search found no art for. */

import { useMutation } from '@tanstack/react-query'
import { Check, ChevronDown, ChevronRight, FileDown, ListPlus, Printer, Save, TriangleAlert, X } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'

import { PRINT_USE } from '@/components/aethertap'
import { Choice } from '@/components/choice'
import { DesktopOnly, StoppedReason } from '@/components/print-queue'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { api, errorText, queryClient, type Sheet } from '@/lib/api'
import { unsearched } from '@/lib/art-pick'
import { canExport } from '@/lib/exporting'
import {
  PRINT_QUEUE,
  cancelQueue,
  exportPrints,
  getQueueRun,
  subscribeQueueRun,
  usePrintQueue,
} from '@/lib/print-queue'
import {
  RESOLUTIONS,
  markPrinted,
  missingArt,
  saveSheet,
  settleCounts,
  unfoundCards,
  unmarkPrinted,
  type Print,
  type UnfoundCard,
} from '@/lib/prints'
import { sendPrint, useRecipients } from '@/lib/received'
import { cn } from '@/lib/utils'
import { windowHeaderClass, windowIconClass, windowTitleClass } from '@/lib/window'

const STATES = { waiting: 'Sent', accepted: 'Accepted', refused: 'Refused' } as const

/** Export PDF: while it runs the button itself fills, and its X stops it. */
function ExportButton({
  running,
  disabled,
  onStart,
  onCancel,
  variant,
  className,
}: {
  /** How far it is, 0 to 1, and its words; none while nothing runs. */
  running: { part: number; text: string } | null
  disabled: boolean
  onStart: () => void
  onCancel: () => void
  variant?: 'default' | 'outline'
  className?: string
}) {
  if (!running)
    return (
      <Button variant={variant} className={className} disabled={disabled} onClick={onStart}>
        <FileDown />
        <span className="max-md:sr-only">Export PDF</span>
        <span aria-hidden className="md:hidden">
          Export
        </span>
      </Button>
    )
  const percent = Math.round(running.part * 100)
  return (
    <div
      className={cn(
        'relative flex h-9 min-w-0 overflow-hidden rounded-md border border-accent bg-accent/15 text-sm font-medium text-ink',
        className,
      )}
    >
      <span
        aria-hidden
        className="absolute inset-y-0 left-0 bg-accent/45 transition-[width] motion-reduce:transition-none"
        style={{ width: `${percent}%` }}
      />
      <span
        role="progressbar"
        aria-label="Export"
        aria-valuenow={percent}
        aria-valuetext={running.text}
        className="relative min-w-0 grow self-center truncate px-3 text-center tabular-nums"
      >
        {/* The phone's bar has no room for the words. */}
        <span className="md:hidden">{percent}%</span>
        <span className="max-md:hidden">{running.text}</span>
      </span>
      <button
        type="button"
        aria-label="Cancel the export"
        onClick={onCancel}
        className="relative grid w-9 shrink-0 place-items-center border-l border-accent/60 outline-none hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:w-11"
      >
        <X aria-hidden className="size-4" />
      </button>
    </div>
  )
}

export function ExportBar({
  print,
  sheet,
  onChange,
  unsaved,
  onSaveSlots,
  findArt,
  perSheet,
  pointed = null,
  onPoint,
}: {
  print: Print
  sheet: Sheet
  onChange: (s: Sheet) => void
  unsaved: boolean
  onSaveSlots: () => Promise<void>
  /** Find art again, for the footer of a phone; none on a print somebody sent. */
  findArt?: React.ReactNode
  /** Cards on one sheet, to say which sheet a card is on. */
  perSheet: number
  /** The slot whose line was pressed last. */
  pointed?: number | null
  /** Brings a slot into sight on the sheets. */
  onPoint: (index: number) => void
}) {
  // A print somebody sent is never written to, so its layout is not saved before anything either.
  const received = Boolean(print.received)
  const keepSheet = async () => {
    if (!received) await saveSheet(print.id, sheet)
  }
  const run = useSyncExternalStore(subscribeQueueRun, getQueueRun, getQueueRun)
  const current = run?.active && run.current?.id === print.id ? run.current : null
  const start = useMutation({
    mutationFn: async () => {
      // The layout on screen is saved first, so the export uses it as shown.
      await keepSheet()
      await exportPrints([print], false)
    },
    onError: (error) => toast.error(errorText(error)),
  })
  const queue = usePrintQueue()
  const queued = queue.data?.some((p) => p.id === print.id) ?? false
  // Only this counts a card as printed: an export can be a test, or be made twice.
  const takeBack = useMutation({
    mutationFn: (mark: number) => unmarkPrinted(print.id, mark),
    onSuccess: settleCounts,
    onError: (error) => toast.error(errorText(error)),
  })
  const mark = useMutation({
    mutationFn: async () => {
      await keepSheet()
      return markPrinted(print.id)
    },
    onSuccess: (made) => {
      settleCounts(made.print)
      toast.success(`${print.name} marked as printed`, {
        action: { label: 'Undo', onClick: () => takeBack.mutate(made.mark) },
      })
    },
    onError: (error) => toast.error(errorText(error)),
  })
  // Save the draft slots; the print is saved alone, its art never going to the deck.
  const [saving, setSaving] = useState(false)
  const savePrint = async () => {
    setSaving(true)
    try {
      await onSaveSlots()
    } catch {
      // Saving failed; usePrintChange said so and the draft stays unsaved.
    } finally {
      setSaving(false)
    }
  }
  // A print with a card that has no picture is not exported, queued or sent; it can still be saved.
  const empty = !print.slots.some(Boolean)
  const unfound = received ? [] : unfoundCards(print, perSheet)
  const held = unsaved || missingArt(print).length > 0 || empty || Boolean(print.received?.waiting)
  const exportButton = (className: string, variant?: 'default' | 'outline') => (
    <ExportButton
      variant={variant}
      className={className}
      disabled={held || start.isPending || run?.active === true}
      running={current ? { part: current.fraction, text: current.text } : null}
      onStart={() => start.mutate()}
      onCancel={cancelQueue}
    />
  )
  const saveButton = (className: string) => (
    <Button
      variant={unsaved || saving ? 'default' : 'outline'}
      className={className}
      disabled={!unsaved && !saving}
      busy={saving}
      failed={unsaved}
      busyLabel="Saving"
      doneLabel="Saved"
      onClick={() => void savePrint()}
    >
      <Save />
      Save
    </Button>
  )
  const stopped = run?.stopped[print.id]
  return (
    <>
      <div className="shrink-0 overflow-hidden rounded-xl border border-line bg-surface shadow-raised">
        <div className={cn(windowHeaderClass, 'flex items-center border-b border-line')}>
          <FileDown aria-hidden className={windowIconClass} />
          <h2 className={windowTitleClass}>Export</h2>
        </div>
        {unsaved || saving ? (
          // A phone has Save in the bar at its foot.
          <div className="flex min-h-13 items-center justify-between gap-2 border-b border-line bg-accent/12 py-2 pr-3 pl-4 text-sm">
            Unsaved changes
            {saveButton('h-8 max-md:hidden pointer-coarse:min-h-11')}
          </div>
        ) : null}
        {stopped ? (
          <div className="flex gap-2 border-b border-line px-4 py-3 text-xs">
            <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-bad" />
            <StoppedReason text={stopped} className="min-w-0 grow" />
          </div>
        ) : null}
        <div className="space-y-2 px-4 py-3.5">
          {/* A phone has Export PDF in the bar at its foot. */}
          {canExport ? exportButton('h-10 w-full max-md:hidden pointer-coarse:h-11') : <DesktopOnly />}
          <div className="flex gap-2">
            <AddToQueue print={print} keepSheet={keepSheet} queued={queued} disabled={held} />
            <Button
              variant="outline"
              className="min-w-0 grow has-[>svg]:px-2 pointer-coarse:min-h-11"
              disabled={unsaved || empty || Boolean(print.received?.waiting)}
              busy={mark.isPending}
              failed={mark.isError}
              busyLabel="Marking"
              doneLabel="Marked"
              onClick={() => mark.mutate()}
            >
              <Printer />
              Mark as printed
            </Button>
          </div>
          <p className="pt-1 text-xs text-ink-faint">For {PRINT_USE}</p>
        </div>
        {received ? null : (
          <div className="space-y-2 border-t border-line px-4 pt-3 pb-3.5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium">Quality</span>
              <Choice
                label="Quality"
                className="h-9 w-44 data-[size=sm]:h-9 max-md:min-h-11 pointer-coarse:min-h-11"
                value={sheet.dpi_auto ? 'auto' : String(sheet.dpi)}
                options={[
                  { value: 'auto', label: sheet.dpi_auto ? `Auto, ${sheet.dpi} DPI` : 'Auto' },
                  ...[...new Set<number>(sheet.dpi_auto ? RESOLUTIONS : [...RESOLUTIONS, sheet.dpi])]
                    .sort((a, b) => a - b)
                    .map((d) => ({ value: String(d), label: `${d} DPI` })),
                ]}
                onChange={(v) =>
                  onChange(v === 'auto' ? { ...sheet, dpi_auto: true } : { ...sheet, dpi: Number(v), dpi_auto: false })
                }
              />
            </div>
            <p className="text-xs text-ink-dim">
              Auto matches the sharpest art in the print.
              {sheet.ai.enabled ? ' With Upscaling on, it never goes under 1200 DPI.' : ''}
            </p>
          </div>
        )}
        {unfound.length ? <Unfound cards={unfound} pointed={pointed} onPoint={onPoint} /> : null}
      </div>
      {/* A phone reaches what it does most without scrolling past the sheets. */}
      {canExport || !received ? (
        <div
          data-phone-foot
          className="fixed inset-x-0 bottom-0 z-40 mb-0! hidden items-center gap-2 border-t border-line bg-surface px-3 pt-2 pb-[calc(0.5rem+var(--edge-bottom))] max-md:flex"
        >
          {findArt}
          {received ? null : saveButton('min-h-11 flex-1 px-2')}
          {canExport
            ? exportButton('h-11 flex-1 px-2', findArt && unsearched(print.slots) ? 'outline' : 'default')
            : null}
        </div>
      ) : null}
    </>
  )
}

/** The cards a full search found nothing for, and those without any picture, in sheet order: pressing
 * one brings it into sight on the sheets. */
function Unfound({
  cards,
  pointed,
  onPoint,
}: {
  cards: UnfoundCard[]
  pointed: number | null
  onPoint: (index: number) => void
}) {
  const n = cards.length
  const words = cards.every((c) => !c.picture)
    ? `${n} ${n === 1 ? 'card has' : 'cards have'} no picture`
    : `${n} ${n === 1 ? 'card' : 'cards'} not found on MPC Autofill`
  return (
    <section aria-label={words} className="border-t border-line px-2 pt-3">
      <p className="flex items-center gap-2 px-2 pb-1.5 text-xs text-wait">
        <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
        {words}
      </p>
      {/* Half a line shows at the foot of a long list, so it is seen to go on. */}
      <ol className="max-h-44 overflow-y-auto pb-2 pointer-coarse:max-h-[9.625rem]">
        {cards.map((c, i) => (
          <li key={c.index}>
            <button
              type="button"
              aria-current={pointed === c.index || undefined}
              onClick={() => onPoint(c.index)}
              className={cn(
                'flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm outline-none hover:bg-accent-bg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:h-11',
                pointed === c.index && 'bg-accent-bg',
              )}
            >
              <span className="min-w-4 text-ink-dim tabular-nums">{i + 1}</span>
              <span className="min-w-0 grow truncate">{c.name}</span>
              <span className={cn('shrink-0 text-xs', c.picture ? 'text-ink-dim' : 'text-wait')}>
                {c.picture ? '' : 'No picture, '}
                {c.picture ? 'Sheet' : 'sheet'} {c.sheet}
              </span>
              <ChevronRight aria-hidden className="size-3.5 shrink-0 text-ink-dim" />
            </button>
          </li>
        ))}
      </ol>
    </section>
  )
}

/** Adds the print to the queue, the user's own or, as a copy they accept or refuse, another user's.
 * The layout on screen is saved first, as Export does. */
function AddToQueue({
  print,
  keepSheet,
  queued,
  disabled,
}: {
  print: Print
  keepSheet: () => Promise<void>
  queued: boolean
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const received = Boolean(print.received)
  const people = useRecipients(print.id, open && !received)
  const add = useMutation({
    mutationFn: async (to: { id: number; username: string } | null) => {
      await keepSheet()
      if (to) await sendPrint(print.id, to.id)
      else await api(`/api/print-queue/${print.id}`, { method: 'POST' })
    },
    onSuccess: (_, to) => {
      if (to) toast.success(`Sent to ${to.username}`)
      else void queryClient.invalidateQueries({ queryKey: PRINT_QUEUE })
    },
    onError: (error) => toast.error(errorText(error)),
  })
  const item = 'justify-between gap-6 pointer-coarse:min-h-11'
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          className="min-w-0 grow has-[>svg]:px-2 pointer-coarse:min-h-11"
          disabled={disabled}
          busy={add.isPending}
          failed={add.isError}
          busyLabel="Adding"
          doneLabel="Added"
        >
          {queued ? <Check /> : <ListPlus />}
          Add to queue
          <ChevronDown className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 min-w-52 overflow-y-auto">
        <DropdownMenuLabel className="text-2xs text-ink-faint">Add to the queue of</DropdownMenuLabel>
        <DropdownMenuItem className={item} disabled={queued} onSelect={() => add.mutate(null)}>
          You
          {queued ? <span className="text-2xs text-ink-faint">In the queue</span> : null}
        </DropdownMenuItem>
        {(received ? [] : (people.data ?? [])).map((p) => (
          <DropdownMenuItem key={p.id} className={item} onSelect={() => add.mutate(p)}>
            <span className="min-w-0 truncate">{p.username}</span>
            {p.state ? (
              <span className={cn('text-2xs', p.state === 'refused' ? 'text-wait' : 'text-ink-faint')}>
                {STATES[p.state]}
              </span>
            ) : null}
          </DropdownMenuItem>
        ))}
        {people.isError ? <p className="px-2 py-1.5 text-xs text-bad">{errorText(people.error)}</p> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
