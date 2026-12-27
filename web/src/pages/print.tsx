import { useMutation } from '@tanstack/react-query'
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  Ellipsis,
  Layers,
  Pencil,
  Printer,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useBlocker, useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'

import { Loading } from '@/components/aethertap'
import { ArtBar, FindArt, type Finding } from '@/components/art-bar'
import { CardDialog } from '@/components/card-dialog'
import { ExportBar } from '@/components/export-bar'
import { Notice, Page, PageHeader } from '@/components/layout'
import { UnlockDialog } from '@/components/preset-bar'
import { PrintArt } from '@/components/print-art'
import { GuidesPanel, PagePanel, PresetPanel, UpscalePanel } from '@/components/print-panels'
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { useAddressWindow } from '@/lib/address-window'
import { api, errorText, queryClient, type Preset, type Sheet } from '@/lib/api'
import { pickArt, type ArtShown } from '@/lib/art-pick'
import { controlClass } from '@/lib/control'
import { TYPES } from '@/lib/deck-stats'
import { useDecks, type CardView } from '@/lib/decks'
import { useLockedPreset, withPageSetup } from '@/lib/presets'
import {
  PRINTS,
  draftUnsaved,
  leaveAsks,
  printKey,
  takePrint,
  takeRead,
  usePrint,
  usePrintChange,
  wheelZoom,
  withAutoDpi,
  type Print,
  type Slot,
  type Slots,
} from '@/lib/prints'
import { senderName } from '@/lib/received'
import { layout } from '@/lib/sheet'

const prefersStill = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

export function PrintPage() {
  const id = Number(useParams().id)
  const print = usePrint(id)
  // An error with the print still on screen leaves it there; only a failure with nothing to show
  // replaces the page, and the art picked but not saved stays.
  if (print.isLoadingError)
    return (
      <Page>
        <Notice tone="bad">{errorText(print.error)}</Notice>
      </Page>
    )
  if (!print.data)
    return (
      <Page>
        <Loading label="Opening the print" />
      </Page>
    )
  return <PrintView key={print.data.id} print={print.data} />
}

function PrintView({ print }: { print: Print }) {
  // A print somebody sent is only to look at and export.
  const received = print.received
  // The layout edits on screen at once and saves a moment after the last change.
  const [sheet, setSheet] = useState(print.sheet)
  const timer = useRef<number | undefined>(undefined)
  // Slots on screen are a draft. Every slot edit waits for Save; nothing is sent until then.
  const [savedSlots, setSavedSlots] = useState<Slots>(print.slots)
  const [draftSlots, setDraftSlots] = useState<Slots>(print.slots)
  // The print as the page took it in, for the take-in below and the reads compared against it.
  const taken = useRef(print)
  useEffect(() => {
    takePrint(print.id, taken.current)
  }, [print.id])
  // A read of the print moves the moment on only when it carries the cards, art and layout the
  // page last took in or saved, and a newer moment.
  useEffect(() => {
    takeRead(print.id, print)
  }, [print])
  // The Reload of a refusal: the print is read from the server again and taken as it is; the art
  // not saved stays on screen until it is pressed, and goes with the copy it was made on.
  const reload = () => {
    // A layout edit still waiting to save goes with the draft it was made on.
    window.clearTimeout(timer.current)
    void queryClient
      .fetchQuery({ queryKey: printKey(print.id), queryFn: () => api<Print>(`/api/prints/${print.id}`) })
      .then((fresh) => {
        takePrint(print.id, fresh)
        setSheet(fresh.sheet)
        setSavedSlots(fresh.slots)
        setDraftSlots(fresh.slots)
      })
      .catch((error) => toast.error(errorText(error)))
  }
  const change = usePrintChange(print.id, reload)
  const editSheet = (next: Sheet) => {
    setSheet(next)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => change.mutate({ sheet: withAutoDpi(next, draft.current) }), 400)
  }
  // A preset's page setup replaces the layout's at once, and it becomes the one a new print
  // starts from; the print's own art, upscaling and DPI stay.
  const applyPreset = (p: Preset) => {
    window.clearTimeout(timer.current)
    const next = withPageSetup(sheet, p.sheet)
    setSheet(next)
    change.mutate({ sheet: withAutoDpi(next, draftSlots), preset_id: p.id })
  }
  // The layout is saved a moment after its change, by when the art may have changed too.
  const draft = useRef(draftSlots)
  useEffect(() => {
    draft.current = draftSlots
  }, [draftSlots])
  const unsaved = draftUnsaved(draftSlots, savedSlots)
  // The panels read this sheet and every save writes it: an automatic DPI follows the slots on screen.
  const shownSheet = useMemo(() => withAutoDpi(sheet, draftSlots), [sheet, draftSlots])
  // PATCH the draft slots; a refusal keeps the draft and leaves it unsaved. The sheet goes with
  // them, so the server never holds an old DPI.
  const saveSlots = async () => {
    const saved = await change.mutateAsync({ slots: draftSlots, sheet: shownSheet })
    setSavedSlots(saved.slots)
  }
  // Everything reads the draft, not the saved slots.
  const shown = useMemo(() => ({ ...print, slots: draftSlots }), [print, draftSlots])
  // Leaving with unsaved art asks first: a blocked in-app navigation needs a confirmation. A
  // delete is done and the print is gone, so leaving does not ask.
  const deleted = useRef(false)
  const markDeleted = () => {
    deleted.current = true
  }
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    leaveAsks(deleted.current, unsaved, currentLocation.pathname !== nextLocation.pathname),
  )
  useEffect(() => {
    if (!unsaved) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [unsaved])
  // Under a locked preset the page and guides hold still; unlocking makes a new preset to free them.
  const locked = useLockedPreset(print.preset_id)
  const [unlocking, setUnlocking] = useState(false)
  const lock = { name: locked?.name ?? null, onUnlock: () => setUnlocking(true) }
  const slotWindow = useAddressWindow('slot')
  const [finding, setFinding] = useState<Finding | null>(null)
  const findArt = async () => {
    setFinding({ done: 0, total: 0, name: '' })
    try {
      const progress = (done: number, total: number, name: string) => setFinding({ done, total, name })
      const { slots, failed } = await pickArt(shown, shownSheet, progress)
      setDraftSlots(slots)
      if (failed > 0)
        toast.warning(`${failed} ${failed === 1 ? 'card' : 'cards'} could not be searched. Try again in a moment.`)
      setOutcome('all')
    } finally {
      setFinding(null)
    }
  }
  const [outcome, setOutcome] = useState<ArtShown>('all')
  const geo = useMemo(() => layout(shownSheet), [shownSheet])
  const pages = Math.max(1, Math.ceil(draftSlots.length / geo.perSheet))
  // The card picked from the list of those not found, by its slot: it stays the same card when others move.
  const [pointedSlot, setPointedSlot] = useState<Slot | null>(null)
  const pointedAt = pointedSlot ? draftSlots.indexOf(pointedSlot) : -1
  const point = (i: number) => {
    setPointedSlot(draftSlots[i] ?? null)
    setOutcome('all')
    sheetsRef.current
      ?.querySelector(`[data-slot-at="${i}"]`)
      ?.scrollIntoView({ block: 'center', behavior: prefersStill() ? 'auto' : 'smooth' })
  }
  const openArt = (i: number) => slotWindow.open(String(i))
  const cards = draftSlots.filter(Boolean).length
  const [zoom, setZoom] = useState(1)
  const sheetsRef = useRef<HTMLDivElement | null>(null)
  // Ctrl and the wheel zoom the sheets, as in a document viewer: the listener is the native one
  // with passive off, so React's passive onWheel cannot let the browser zoom the page too.
  useEffect(() => {
    const el = sheetsRef.current
    if (!el) return
    return wheelZoom(el, (factor) => setZoom((z) => clampZoom(z * factor)))
  }, [])
  // The first card of what is shown is brought into sight, however many sheets down it is.
  useEffect(() => {
    if (outcome !== 'all')
      sheetsRef.current
        ?.querySelector('[data-shown]')
        ?.scrollIntoView({ block: 'center', behavior: prefersStill() ? 'auto' : 'smooth' })
  }, [outcome])
  // The card being dragged, held here above every sheet: a drop on another sheet moves it there.
  const [dragging, setDragging] = useState<number | null>(null)
  const deck = useDecks().data?.find((d) => d.id === print.deck_id)

  const size = `${cards} ${cards === 1 ? 'card' : 'cards'}, ${pages} ${pages === 1 ? 'sheet' : 'sheets'}`

  return (
    <Page>
      <PageHeader
        title={print.name}
        icon={Printer}
        brief={size}
        parent={
          received
            ? { label: `From ${senderName(received.from)}`, to: '/decks' }
            : deck
              ? { label: deck.name, to: `/decks/${deck.id}` }
              : undefined
        }
      >
        <span className="text-xs text-ink-faint max-md:hidden">{size}</span>
        {received ? null : <SortMenu print={shown} onSort={setDraftSlots} disabled={finding !== null} />}
        <ZoomControl zoom={zoom} onZoom={setZoom} />
        {received ? null : <PrintOptions print={print} onDeleted={markDeleted} />}
      </PageHeader>
      {received ? null : (
        <ArtBar
          sheet={shownSheet}
          slots={draftSlots}
          onChange={editSheet}
          onSlots={setDraftSlots}
          finding={finding}
          onFind={() => void findArt()}
          shown={outcome}
          onShow={setOutcome}
        />
      )}
      {/* Below 1280 px the side column stacks under the sheets in one column. The ! is needed
          because Tailwind sorts lg: after max-xl:, so lg: would still win from 1024 to 1279 px.
          On a phone the bottom leaves room for the footer. */}
      <div className="grid items-start gap-6 max-xl:grid-cols-1! lg:grid-cols-[minmax(0,1fr)_21rem]">
        <div ref={sheetsRef} className="flex flex-wrap justify-center gap-6">
          {finding ? (
            // The search settles every card at its end, so the sheets wait for it rather than take edits it would undo.
            <Loading
              label={
                finding.total
                  ? `Finding art ${Math.min(finding.done + 1, finding.total)} of ${finding.total}`
                  : 'Finding art'
              }
            >
              {finding.name ? <span className="max-w-full truncate text-xs text-ink-faint">{finding.name}</span> : null}
            </Loading>
          ) : (
            Array.from({ length: pages }, (_, p) => (
              <SheetView
                key={p}
                print={shown}
                sheet={shownSheet}
                geo={geo}
                page={p}
                pages={pages}
                onSlots={setDraftSlots}
                onArt={openArt}
                zoom={zoom}
                dragging={dragging}
                setDragging={setDragging}
                shown={outcome}
                pointed={pointedAt}
                readOnly={Boolean(received)}
              />
            ))
          )}
        </div>
        {/* The column stays in the window and scrolls on its own. The !s beat the lg: classes from
            1024 to 1279 px, where Tailwind's sorting would keep it stuck; there it just flows. */}
        <div
          data-side-column
          className="space-y-4 max-xl:static! max-xl:max-h-none! max-xl:overflow-visible! lg:sticky lg:top-[max(1rem,var(--edge-top))] lg:max-h-[calc(100svh-2rem)] lg:overflow-y-auto"
        >
          <ExportBar
            print={shown}
            sheet={shownSheet}
            onChange={editSheet}
            unsaved={unsaved}
            onSaveSlots={saveSlots}
            perSheet={geo.perSheet}
            pointed={pointedAt}
            onPoint={point}
            findArt={
              received ? null : (
                <FindArt
                  finding={finding}
                  slots={draftSlots}
                  onFind={() => void findArt()}
                  className="min-h-11 flex-1 px-2"
                />
              )
            }
          />
          {received ? null : (
            <>
              <PresetPanel sheet={shownSheet} presetId={print.preset_id} onPreset={applyPreset} />
              <PagePanel sheet={shownSheet} geo={geo} onChange={editSheet} lock={lock} />
              <GuidesPanel sheet={shownSheet} onChange={editSheet} lock={lock} />
              <UpscalePanel sheet={shownSheet} onChange={editSheet} />
            </>
          )}
        </div>
      </div>
      {received ? null : <PrintArt print={shown} onSlots={setDraftSlots} />}
      {/* Leaving the print with unsaved art asks first. */}
      <AlertDialog
        open={blocker.state === 'blocked'}
        onOpenChange={(open) => {
          if (!open && blocker.state === 'blocked') blocker.reset()
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave with unsaved art?</AlertDialogTitle>
            <AlertDialogDescription>
              Your art changes are not saved. Leave anyway, or stay and press Save first.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Stay</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={(e) => {
                // The action closes the dialog too, and the reset would block the move proceed()
                // starts a moment later; the dialog closes itself once it is no longer blocked.
                e.preventDefault()
                if (blocker.state === 'blocked') blocker.proceed()
              }}
            >
              Leave
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <CardDialog cards={Object.values(shown.cards)} />
      {locked ? (
        <UnlockDialog
          preset={locked}
          sheet={shownSheet}
          open={unlocking}
          onOpenChange={setUnlocking}
          onApply={applyPreset}
        />
      ) : null}
    </Page>
  )
}

const RARITY = ['mythic', 'rare', 'uncommon', 'common']
const COLOUR = 'WUBRG'
const SORTS: { key: string; label: string; by: (c: CardView) => string | number }[] = [
  { key: 'name', label: 'Name', by: (c) => c.name },
  {
    key: 'type',
    label: 'Type',
    by: (c) => {
      const i = TYPES.findIndex((t) => c.type_line.split(' // ')[0]?.includes(t))
      return i < 0 ? TYPES.length : i
    },
  },
  { key: 'value', label: 'Mana value', by: (c) => c.cmc },
  {
    key: 'colour',
    label: 'Colour',
    by: (c) => (c.colors.length === 0 ? 99 : c.colors.length > 1 ? 50 : COLOUR.indexOf(c.colors[0] ?? '')),
  },
  {
    key: 'rarity',
    label: 'Rarity',
    by: (c) => (RARITY.includes(c.rarity) ? RARITY.indexOf(c.rarity) : RARITY.length),
  },
]

/** Sorting reorders the slots once, in either direction; empty slots are dropped, dragging still
 * works after. */
function SortMenu({ print, onSort, disabled }: { print: Print; onSort: (slots: Slots) => void; disabled: boolean }) {
  const [by, setBy] = useState<string | null>(null)
  const [down, setDown] = useState(false)
  const sort = (key: string, descending: boolean) => {
    const rule = SORTS.find((s) => s.key === key)
    if (!rule) return
    setBy(key)
    setDown(descending)
    const value = (s: Slot) => {
      const c = print.cards[s.card]
      return c ? rule.by(c) : ''
    }
    const sorted = print.slots
      .filter((s): s is Slot => Boolean(s))
      .map((s, i) => ({ s, i }))
      .sort((a, b) => {
        const x = value(a.s)
        const y = value(b.s)
        const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
        const named = order || (print.cards[a.s.card]?.name ?? '').localeCompare(print.cards[b.s.card]?.name ?? '')
        return (descending ? -named : named) || a.i - b.i
      })
      .map(({ s }) => s)
    onSort(sorted)
  }
  return (
    <div className="flex items-center gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button type="button" className={controlClass()} disabled={disabled}>
            <ArrowDownUp className="size-3.5" />
            {SORTS.find((s) => s.key === by)?.label ?? 'Sort'}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {SORTS.map((s) => (
            <DropdownMenuItem key={s.key} onSelect={() => sort(s.key, down)}>
              {s.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        type="button"
        aria-label={down ? 'Descending' : 'Ascending'}
        className={controlClass()}
        onClick={() => (by ? sort(by, !down) : setDown((d) => !d))}
      >
        {down ? <ArrowDown className="size-3.5" /> : <ArrowUp className="size-3.5" />}
      </button>
    </div>
  )
}

const ZOOM_MIN = 0.2
const ZOOM_MAX = 3
const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100))

/** How large the sheets show: 100% fills the free width, less puts several in a row. */
function ZoomControl({ zoom, onZoom }: { zoom: number; onZoom: (z: number) => void }) {
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        aria-label="Zoom out"
        className={controlClass()}
        onClick={() => onZoom(clampZoom(zoom / 1.25))}
      >
        <ZoomOut className="size-3.5" />
      </button>
      <button type="button" className={`${controlClass()} w-14 justify-center`} onClick={() => onZoom(1)}>
        {Math.round(zoom * 100)}%
      </button>
      <button
        type="button"
        aria-label="Zoom in"
        className={controlClass()}
        onClick={() => onZoom(clampZoom(zoom * 1.25))}
      >
        <ZoomIn className="size-3.5" />
      </button>
    </div>
  )
}

function PrintOptions({ print, onDeleted }: { print: Print; onDeleted: () => void }) {
  const navigate = useNavigate()
  const change = usePrintChange(print.id)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [name, setName] = useState(print.name)
  const remove = useMutation({
    mutationFn: () => api<{ removed: boolean }>(`/api/prints/${print.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      // The print is gone: leaving does not ask about art it no longer holds.
      onDeleted()
      queryClient.removeQueries({ queryKey: printKey(print.id) })
      void queryClient.invalidateQueries({ queryKey: PRINTS })
      navigate(print.deck_id ? `/decks/${print.deck_id}` : '/decks')
      toast.success(`Deleted ${print.name}`)
    },
    onError: (error) => toast.error(errorText(error)),
  })
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={controlClass()}>
            <Ellipsis className="size-3.5" />
            Options
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onSelect={() => {
              setName(print.name)
              setRenaming(true)
            }}
          >
            <Pencil />
            Rename
          </DropdownMenuItem>
          {print.deck_id ? (
            <DropdownMenuItem asChild>
              <Link to={`/decks/${print.deck_id}`}>
                <Layers />
                Open the deck
              </Link>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
            <Trash2 />
            Delete print
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={renaming} onOpenChange={setRenaming}>
        <AlertDialogContent>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (name.trim()) change.mutate({ name: name.trim() })
              setRenaming(false)
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Rename print</AlertDialogTitle>
            </AlertDialogHeader>
            <Input className="my-4" aria-label="Print name" value={name} onChange={(e) => setName(e.target.value)} />
            <AlertDialogFooter>
              <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
              <Button type="submit" disabled={!name.trim()}>
                Rename
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {print.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its layout and chosen art go with it; the deck stays. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => remove.mutate()}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
