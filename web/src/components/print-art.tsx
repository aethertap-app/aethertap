import { Check, ChevronLeft, ChevronRight, Image as ImageIcon, SlidersHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { Loading, TapIcon } from '@/components/aethertap'
import { ScanFilters } from '@/components/art-dialog'
import { CardLink } from '@/components/card-preview'
import { Notice } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { useIsMobile } from '@/hooks/use-mobile'
import { useAddressWindow } from '@/lib/address-window'
import { errorText } from '@/lib/api'
import { large } from '@/lib/art-crop'
import { controlClass } from '@/lib/control'
import { mpcImage, type CardView } from '@/lib/decks'
import { useScans, type MpcCard } from '@/lib/mpc-scans'
import { GOOD_DPI, faceName, isToken, slotDpi, type MpcArt, type Print, type Slot } from '@/lib/prints'
import { cn } from '@/lib/utils'

/** Picks what one slot prints: one of MPC Autofill's scans, or Scryfall's picture again. */
export function PrintArt({ print, onSlots }: { print: Print; onSlots: (slots: (Slot | null)[]) => void }) {
  const win = useAddressWindow('slot')
  const index = Number(win.value)
  const slot = win.value !== null ? print.slots[index] : undefined
  const card = slot ? print.cards[slot.card] : undefined
  const [all, setAll] = useState(true)
  if (!slot || !card) return null
  // Previous and next walk the filled slots, in print order.
  const filled = print.slots.flatMap((s, i) => (s ? [i] : []))
  const at = filled.indexOf(index)
  const go = (step: number) => {
    const next = filled[at + step]
    if (next !== undefined) win.swap(String(next))
  }
  const copies = print.slots.filter((s) => s?.card === slot.card && s.face === slot.face).length
  const choose = (art: MpcArt | null) => {
    const same = (s: Slot, i: number) => (all ? s.card === slot.card && s.face === slot.face : i === index)
    onSlots(print.slots.map((s, i) => (s && same(s, i) ? { ...s, art, by_hand: true, not_found: false } : s)))
  }
  return (
    <Dialog open onOpenChange={(o) => !o && win.close()}>
      <DialogContent
        icon={ImageIcon}
        title={
          <>
            <CardLink card={card} className="hover:underline">
              {faceName(slot, card)}
            </CardLink>
            {card.back_image ? (
              <span className="ml-2 text-xs font-medium text-wait normal-case">
                {slot.face === 1 ? 'Back face' : 'Front face'}
              </span>
            ) : null}
          </>
        }
        actions={
          <>
            <button
              type="button"
              aria-label="Previous card"
              className={controlClass()}
              disabled={at <= 0}
              onClick={() => go(-1)}
            >
              <ChevronLeft className="size-3.5" />
            </button>
            <span className="text-xs whitespace-nowrap text-ink-faint tabular-nums">
              {at + 1} / {filled.length}
            </span>
            <button
              type="button"
              aria-label="Next card"
              className={controlClass()}
              disabled={at >= filled.length - 1}
              onClick={() => go(1)}
            >
              <ChevronRight className="size-3.5" />
            </button>
          </>
        }
        className="h-[92svh] max-h-none w-[96vw] max-w-[1200px] max-md:w-full sm:max-w-[1200px]"
        bodyClassName="p-0"
      >
        <ArtViewer at={index} slot={slot} card={card} copies={copies} all={all} onAll={setAll} onChoose={choose} />
      </DialogContent>
    </Dialog>
  )
}

/** The art looked at: a scan, or null for Scryfall's picture. */
type Art = (MpcArt & Partial<Pick<MpcCard, 'language' | 'tags'>>) | null

const RADIUS = 'rounded-[4.75%/3.5%]'

/** One art large, the others in a strip below, Scryfall's picture always first. Looking changes
 * nothing: the button does. */
export function ArtViewer({
  at: place,
  slot,
  card,
  copies,
  all,
  onAll,
  onChoose,
}: {
  /** The slot's place in the print: another one opens on its own art, and the filters stay. */
  at: number
  slot: Slot
  card: CardView
  /** How many slots hold this face of this card. */
  copies: number
  /** Whether a pick is for every copy. */
  all: boolean
  onAll: (all: boolean) => void
  onChoose: (art: MpcArt | null) => void
}) {
  const phone = useIsMobile()
  const scans = useScans(faceName(slot, card), isToken(card))
  const { results, shown } = scans
  // It opens on the art that prints now, also when the filters leave that one out of the strip.
  const [looked, setLooked] = useState<{ place: number; art: Art } | null>(null)
  const view: Art = looked?.place === place ? looked.art : slot.art
  const setView = (art: Art) => setLooked({ place, art })
  // A scan whose file Google Drive will not give out cannot be printed either.
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set())
  const failed = (id: string) => setBroken((b) => new Set(b).add(id))

  const scryfall = (slot.face === 1 ? card.back_image : card.image) ?? null
  const list: Art[] = [null, ...shown]
  const at = list.findIndex((a) => a?.id === view?.id)
  const art: Art = at < 0 ? view : (list[at] ?? null)
  const src = art ? (broken.has(art.id) ? null : mpcImage(art, 900)) : large(scryfall)
  const now = art?.id === slot.art?.id
  const step = (by: number) => {
    const next = at < 0 ? (by > 0 ? 1 : 0) : at + by
    if (next >= 0 && next < list.length) setView(list[next] ?? null)
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Typing in a filter keeps its arrows, and so does an open list.
      if (e.target instanceof Element && e.target.closest('input, [role=listbox], [role=combobox], [role=radio]'))
        return
      if (e.key === 'ArrowRight') step(1)
      else if (e.key === 'ArrowLeft') step(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  // The pressed one is what prints; the ringed one is what is looked at.
  const viewed = useRef<HTMLButtonElement>(null)
  // Braces, not an expression: newer browsers answer a scroll with a promise, which React would call as the clean-up.
  useEffect(() => {
    void viewed.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [art?.id, place, results.data])

  const dpi = art ? art.dpi : slotDpi({ ...slot, art: null })
  const words = art ? (at > 0 ? `Scan ${at} of ${shown.length}` : 'Scan') : 'Scryfall art'
  const facts: [string, string | undefined][] = art
    ? [
        ['Contributor', art.source],
        ['Language', art.language],
        ['Tags', art.tags?.join(', ')],
      ]
    : [
        ['Set', `${card.set_name} ${card.collector_number}`],
        ['Artist', card.artist],
      ]
  const copiesSwitch =
    copies > 1 ? (
      <label className="flex items-center gap-2 text-sm text-ink-dim max-md:min-h-11">
        <Switch checked={all} onCheckedChange={onAll} />
        All {copies} copies
      </label>
    ) : null
  const print = (
    <Button
      size="lg"
      className="w-full"
      disabled={now || !src}
      onClick={() => onChoose(art ? { id: art.id, name: art.name, dpi: art.dpi, source: art.source } : null)}
    >
      <Check />
      {now ? 'Selected' : 'Select'}
    </Button>
  )
  const arrow = (by: 1 | -1) => (
    <Button
      variant="outline"
      size="icon"
      className="size-11 shrink-0"
      aria-label={by < 0 ? 'Previous art' : 'Next art'}
      disabled={by < 0 ? at === 0 : at === list.length - 1}
      onClick={() => step(by)}
    >
      {by < 0 ? <ChevronLeft /> : <ChevronRight />}
    </Button>
  )
  const picture = src ? (
    <img
      key={src}
      src={src}
      alt={`${faceName(slot, card)}, ${words}`}
      className={cn('max-h-full max-w-full border border-line-strong object-contain shadow-raised', RADIUS)}
      onError={() => art && failed(art.id)}
    />
  ) : (
    <div
      className={cn(
        'grid aspect-[63/88] h-full max-w-full place-items-center bg-raised p-4 text-center text-xs text-ink-faint',
        RADIUS,
      )}
    >
      {art ? 'Not available' : faceName(slot, card)}
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      {phone ? null : (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
          <ScanFilters scans={scans} />
          {results.data ? (
            <span className="text-xs text-ink-faint">
              {shown.length} of {results.data.total}
            </span>
          ) : null}
        </div>
      )}
      {phone ? (
        <div className="flex min-h-0 grow flex-col gap-3 px-4 pt-4 pb-3">
          <div className="flex min-h-0 grow items-center justify-center">{picture}</div>
          <div className="flex items-center gap-3">
            {arrow(-1)}
            <div className="min-w-0 grow text-center">
              <p className="truncate text-sm font-medium">{art ? art.source : 'Scryfall art'}</p>
              <p className="truncate text-xs text-ink-dim">
                <span className={dpi >= GOOD_DPI ? 'text-good' : undefined}>{dpi} DPI</span>
                {at > 0 ? ` · ${at} of ${shown.length}` : null}
              </p>
            </div>
            {arrow(1)}
          </div>
          <div className="flex items-center justify-between gap-3">
            {copiesSwitch}
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" className="ml-auto">
                  <SlidersHorizontal />
                  {scans.changed ? `Filters ${scans.changed}` : 'Filters'}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="flex flex-col gap-2">
                <ScanFilters scans={scans} stacked />
              </PopoverContent>
            </Popover>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 grow items-center justify-center gap-7 px-7 py-5">
          {arrow(-1)}
          <div className="flex h-full min-w-0 items-center justify-center">{picture}</div>
          {arrow(1)}
          <div className="flex w-[17rem] shrink-0 flex-col gap-4">
            <div className="text-sm">
              <p className="pb-2.5 text-ink-faint">{words}</p>
              <dl>
                {[['DPI', String(dpi)] as const, ...facts].map(([name, value]) =>
                  value ? (
                    <div key={name} className="flex justify-between gap-4 border-t border-line py-2.5">
                      <dt className="text-ink-faint">{name}</dt>
                      <dd
                        className={cn(
                          'min-w-0 text-right wrap-break-word',
                          name === 'DPI' && dpi >= GOOD_DPI && 'text-good',
                        )}
                      >
                        {value}
                      </dd>
                    </div>
                  ) : null,
                )}
              </dl>
            </div>
            {copiesSwitch}
            {print}
          </div>
        </div>
      )}
      <div className="flex shrink-0 items-center gap-3 overflow-x-auto border-t border-line bg-raised/40 px-5 py-3 max-md:px-4">
        {list.map((a, i) => {
          const thumb = a ? (broken.has(a.id) ? null : mpcImage(a, 300)) : scryfall
          const prints = a?.id === slot.art?.id
          return (
            <button
              key={a?.id ?? 'scryfall'}
              ref={i === at ? viewed : undefined}
              type="button"
              aria-label={a ? `${a.source}, ${a.dpi} DPI` : 'Scryfall art'}
              aria-pressed={prints}
              aria-current={i === at || undefined}
              className={cn(
                'relative w-18 shrink-0 cursor-pointer max-md:w-15',
                RADIUS,
                i === at
                  ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface'
                  : 'hover:ring-2 hover:ring-line-strong',
                // A little room sets Scryfall's picture apart from the scans.
                i === 0 && 'mr-3',
              )}
              onClick={() => setView(a)}
            >
              {thumb ? (
                <img
                  src={thumb}
                  alt=""
                  loading="lazy"
                  className={cn('aspect-[63/88] w-full border border-line-strong object-cover', RADIUS)}
                  onError={() => a && failed(a.id)}
                />
              ) : (
                <span
                  className={cn(
                    'grid aspect-[63/88] w-full place-items-center bg-raised text-2xs text-ink-faint',
                    RADIUS,
                  )}
                >
                  None
                </span>
              )}
              {prints ? (
                <span className="absolute right-0.5 bottom-0.5 grid size-5 place-items-center rounded bg-ground/85 text-ink-dim">
                  <TapIcon className="size-4" />
                </span>
              ) : null}
            </button>
          )
        })}
        {results.isError ? (
          <Notice tone="bad">{errorText(results.error)}</Notice>
        ) : !results.data ? (
          <Loading size="panel" label="Looking for art" className="min-h-24 py-0" />
        ) : shown.length === 0 ? (
          <p className="text-sm text-ink-dim">
            {results.data.total === 0 ? 'MPC Autofill has no scans of this card' : 'No scans match the filters'}
          </p>
        ) : null}
      </div>
      {phone ? <div className="px-4 pt-3 pb-[max(1rem,var(--edge-bottom))]">{print}</div> : null}
    </div>
  )
}
