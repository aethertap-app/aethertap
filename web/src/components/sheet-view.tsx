/** The sheets of a print, as they will be exported, with what each card's art and counts say over them. */

import { Ellipsis, FileDown, Printer, Repeat2, Sparkles, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { CardLink } from '@/components/card-preview'
import {
  AlertDialog,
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
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import type { Sheet } from '@/lib/api'
import { artOutcome, type ArtShown } from '@/lib/art-pick'
import { controlClass } from '@/lib/control'
import { setCardDragImage } from '@/lib/drag-image'
import {
  faceName,
  moveSlot,
  slotDpi,
  slotImage,
  slotQuality,
  willUpscale,
  wrapName,
  type Print,
  type Slots,
} from '@/lib/prints'
import {
  CARD_H,
  CARD_W,
  MARK_LENGTH_MM,
  MARK_SQUARE_MM,
  MARK_THICK_MM,
  MPC_BLEED,
  PAGE_LINE_MM,
  guidePath,
  type layout,
} from '@/lib/sheet'
import { cn } from '@/lib/utils'

/** One sheet at its real proportions: page lines under the cards, guides over them, the number below. */
export function SheetView({
  print,
  sheet,
  geo,
  page,
  pages,
  onSlots = () => {},
  onArt = () => {},
  zoom,
  dragging = null,
  setDragging = () => {},
  shown = 'all',
  pointed = null,
  readOnly = false,
}: {
  print: Print
  sheet: Sheet
  geo: ReturnType<typeof layout>
  page: number
  pages: number
  onSlots?: (slots: Slots) => void
  onArt?: (index: number) => void
  zoom: number
  /** The card being dragged, held above all sheets so a drop on this one reaches it too. */
  dragging?: number | null
  setDragging?: (index: number | null) => void
  /** Which cards stand out, by how their art was found; the others dim. */
  shown?: ArtShown
  /** The slot picked from the list of cards not found, which stands out more. */
  pointed?: number | null
  /** A print that is only to look at: nothing opens, moves or changes. */
  readOnly?: boolean
}) {
  const W = sheet.page_width_mm
  const H = sheet.page_height_mm
  const b = sheet.bleed_mm
  const first = page * geo.perSheet
  const turn = `rotate(${sheet.rotation_deg} ${W / 2} ${H / 2})`
  // A print can hold a hundred pictures: a sheet asks for its own once it comes near the window.
  const figure = useRef<HTMLElement>(null)
  const [near, setNear] = useState(page === 0)
  useEffect(() => {
    const el = figure.current
    if (near || !el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true)
      },
      { rootMargin: '100% 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [near])
  const move = (from: number, to: number) => {
    onSlots(moveSlot(print.slots, from, to))
  }
  return (
    <figure ref={figure} className="shrink-0" style={{ width: `calc(${zoom * 100}% - ${zoom < 1 ? 1.5 : 0}rem)` }}>
      <div
        data-look="dark"
        className="relative w-full bg-white text-ink shadow-raised"
        style={{ aspectRatio: `${W} / ${H}` }}
      >
        <svg viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 size-full" aria-hidden>
          <g transform={turn}>
            {sheet.page_lines ? (
              <g stroke="black" strokeWidth={PAGE_LINE_MM}>
                {geo.linesX.map((x) => (
                  <line key={`x${x}`} x1={x} x2={x} y1={0} y2={H} />
                ))}
                {geo.linesY.map((y) => (
                  <line key={`y${y}`} y1={y} y2={y} x1={0} x2={W} />
                ))}
              </g>
            ) : null}
            {geo.cells.map((cell, i) => {
              const slot = print.slots[first + i]
              if (!slot) return null
              const card = print.cards[slot.card]
              const src = slotImage(slot, card)
              // shortcut: the preview fills a Scryfall card's bleed with black, the colour of most
              // borders; the export extends the art's own edge instead.
              // The art reaches past the trim by its bleed, or into the gaps when they are filled.
              const ab = geo.artBleed
              const box = { x: cell.x + b - ab, y: cell.y + b - ab, w: CARD_W + 2 * ab, h: CARD_H + 2 * ab }
              const art = slot.art
                ? { x: ab - MPC_BLEED, y: ab - MPC_BLEED, w: CARD_W + 2 * MPC_BLEED, h: CARD_H + 2 * MPC_BLEED }
                : { x: ab, y: ab, w: CARD_W, h: CARD_H }
              const lines = src ? [] : wrapName(card ? faceName(slot, card) : '')
              return (
                // Live preview: the place is a CSS transform, so a changed layout glides every card
                // to its new place instead of jumping (a nested svg's own x and y do not transition).
                <g key={i} className="glide" style={{ transform: `translate(${box.x}px, ${box.y}px)` }}>
                  <svg width={box.w} height={box.h}>
                    {src ? (
                      <>
                        <rect width="100%" height="100%" fill="black" />
                        <image
                          href={near ? src : undefined}
                          className="glide"
                          style={{ x: `${art.x}px`, y: `${art.y}px`, width: `${art.w}px`, height: `${art.h}px` }}
                          preserveAspectRatio="none"
                        />
                      </>
                    ) : (
                      // A card with no art to print: a placeholder carrying the face's name. It
                      // is clicked and dragged like any card.
                      <g>
                        <rect width="100%" height="100%" fill="#e4e4e7" />
                        {lines.map((line, k) => (
                          <text
                            key={k}
                            x={box.w / 2}
                            y={box.h / 2 + (k - (lines.length - 1) / 2) * 4}
                            fontSize={3.2}
                            fontFamily="Helvetica, Arial, sans-serif"
                            fill="#52525b"
                            textAnchor="middle"
                            dominantBaseline="central"
                          >
                            {line}
                          </text>
                        ))}
                      </g>
                    )}
                  </svg>
                </g>
              )
            })}
            {sheet.guides ? (
              <g className="fade-in" stroke={sheet.guide_color} strokeWidth={sheet.guide_width_mm} fill="none">
                {geo.cells.map((cell, i) =>
                  print.slots[first + i] ? (
                    <path key={i} d={guidePath({ x: cell.x + b, y: cell.y + b, w: CARD_W, h: CARD_H }, sheet, i)} />
                  ) : null,
                )}
              </g>
            ) : null}
            {sheet.cutting.cut_layer ? (
              // The cut path, which does not print; shown so its place can be checked.
              <g className="fade-in" stroke="magenta" strokeWidth={0.2} fill="none">
                {geo.cells.map((cell, i) =>
                  print.slots[first + i] ? (
                    <rect key={i} x={cell.x + b} y={cell.y + b} width={CARD_W} height={CARD_H} rx={2.5} />
                  ) : null,
                )}
              </g>
            ) : null}
          </g>
          {sheet.cutting.marks === 'silhouette' ? <Marks sheet={sheet} /> : null}
          {sheet.page_numbers ? (
            <text x={W / 2} y={H - 2.5} fontSize={4.23} fontFamily="Helvetica, Arial, sans-serif" textAnchor="middle">
              P {page + 1}/{pages}
            </text>
          ) : null}
        </svg>
        {/* What can be dragged and opened sits over each slot, turned with the sheet. */}
        <div className="absolute inset-0" style={{ transform: `rotate(${sheet.rotation_deg}deg)` }}>
          {geo.cells.map((cell, i) => {
            const index = first + i
            if (index > print.slots.length) return null
            const slot = print.slots[index]
            // Both faces of a double faced card are printed; each says which it is, so neither is missed.
            const twoFaced = Boolean(slot && print.cards[slot.card]?.back_image)
            const dpi = slot ? slotDpi(slot) : null
            const quality = slot ? slotQuality(slot, sheet) : null
            const printed = slot ? (print.printed[slot.card] ?? 0) : 0
            const exported = slot ? (print.exported[slot.card] ?? 0) : 0
            const bare = slot?.not_found === true && !readOnly
            const pointedAt = pointed === index
            const picture = slot ? slotImage(slot, print.cards[slot.card]) !== null : false
            const outcome = slot && shown !== 'all' ? artOutcome(slot, sheet) : null
            return (
              <div
                key={i}
                data-slot-at={index}
                data-shown={outcome !== null && outcome === shown ? '' : undefined}
                className={cn(
                  'glide group @container absolute',
                  !slot && 'rounded-sm border border-dashed border-ink-faint/60',
                  slot && !readOnly && 'cursor-grab',
                  bare && 'ring-3 ring-wait ring-inset',
                  pointedAt && 'z-10 ring-4 ring-wait outline-8 outline-wait/45 ring-inset',
                  dragging !== null && dragging !== index && 'hover:ring-2 hover:ring-accent',
                  shown !== 'all' && outcome !== shown && 'bg-white/75',
                )}
                style={{
                  left: `${(cell.x / W) * 100}%`,
                  top: `${(cell.y / H) * 100}%`,
                  width: `${(cell.w / W) * 100}%`,
                  height: `${(cell.h / H) * 100}%`,
                }}
                draggable={Boolean(slot) && !readOnly}
                onDragStart={(e) => {
                  setDragging(index)
                  if (!slot) return
                  const rect = e.currentTarget.getBoundingClientRect()
                  // A rotated sheet's slot has a rotated box: for 90/270 take the shorter side and centre.
                  const turned = sheet.rotation_deg === 90 || sheet.rotation_deg === 270
                  const width = turned ? Math.min(rect.width, rect.height) : rect.width
                  const grab = turned ? undefined : { x: e.clientX - rect.left, y: e.clientY - rect.top }
                  setCardDragImage(e, slotImage(slot, print.cards[slot.card]) ?? undefined, width, grab)
                }}
                onDragEnd={() => setDragging(null)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragging !== null) move(dragging, index)
                  setDragging(null)
                }}
                onClick={() => slot && !readOnly && onArt(index)}
              >
                {twoFaced && slot ? (
                  <span className="pointer-events-none absolute top-1 left-1 flex items-center gap-1 rounded bg-wait px-1.5 py-0.5 text-2xs font-semibold text-surface">
                    <Repeat2 className="size-3" />
                    {slot.face === 1 ? 'Back' : 'Front'}
                  </span>
                ) : null}
                {picture && dpi !== null && quality ? (
                  <QualityMark quality={quality} dpi={dpi} upscaled={willUpscale(dpi, sheet)} />
                ) : null}
                {exported || printed ? <CountMark exported={exported} printed={printed} /> : null}
                {!readOnly && index < print.slots.length ? (
                  // The menu and its dialog render elsewhere, but their clicks still reach the card's art picker.
                  // On a phone or a tablet the trigger shows always: there is no hover to reveal it;
                  // with the keyboard it shows while the menu holds the focus.
                  <div
                    className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <SlotMenu print={print} index={index} perSheet={geo.perSheet} onSlots={onSlots} onArt={onArt} />
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      </div>
      <figcaption className="mt-2 text-center text-2xs text-ink-faint">
        Sheet {page + 1} of {pages}
      </figcaption>
    </figure>
  )
}

const QUALITY = { matching: 'matching quality', lower: 'lower quality' } as const

/** The dot that says how the art stands against the print's DPI. */
export function QualityDot({ quality }: { quality: keyof typeof QUALITY }) {
  return (
    <span
      aria-hidden
      className={cn('size-2 shrink-0 rounded-full', quality === 'matching' ? 'bg-good' : 'bg-ink-faint')}
    />
  )
}

/** How good a slot's art is, at the bottom left of its card, away from the corners its menu and its
 * Front or Back take: a dot with its words, the dot alone on a card too small for them, and a star on
 * art the export upscales. Clicks and drags go through it to the card. */
function QualityMark({ quality, dpi, upscaled }: { quality: keyof typeof QUALITY; dpi: number; upscaled: boolean }) {
  return (
    <span className="pointer-events-none absolute bottom-1 left-1 flex h-4.5 items-center gap-1 rounded bg-surface/90 px-1.25 text-2xs font-medium whitespace-nowrap text-ink">
      <QualityDot quality={quality} />
      <span className="sr-only @min-[8rem]:not-sr-only">{QUALITY[quality]}</span>
      <span className="sr-only">, {dpi} DPI</span>
      {upscaled ? (
        <>
          <Sparkles aria-hidden className="size-3 text-accent-hi" />
          <span className="sr-only">, upscaled</span>
        </>
      ) : null}
    </span>
  )
}

/** How many copies of the card were exported and how many were marked as printed, at the right:
 * beside the quality where both fit, above it where they do not. */
function CountMark({ exported, printed }: { exported: number; printed: number }) {
  return (
    <span
      className={cn(
        'pointer-events-none absolute right-1 bottom-6.5 flex h-4.5 items-center gap-1 rounded bg-surface/90 px-1.25 text-2xs font-semibold text-ink tabular-nums @max-[4rem]:hidden @min-[13rem]:bottom-1',
        Math.max(exported, printed) < 10 && '@min-[5.125rem]:@max-[8rem]:bottom-1',
      )}
    >
      <FileDown aria-hidden className="size-2.5 text-ink-dim" />
      <span className="sr-only">Exported</span>
      {exported}
      <Printer aria-hidden className="ml-0.5 size-2.5 text-ink-dim" />
      <span className="sr-only">, printed</span>
      {printed}
    </span>
  )
}

function SlotMenu({
  print,
  index,
  perSheet,
  onSlots,
  onArt,
}: {
  print: Print
  index: number
  perSheet: number
  onSlots: (slots: Slots) => void
  onArt: (index: number) => void
}) {
  const slot = print.slots[index]
  const insert = (at: number, items: Slots) => {
    const next = [...print.slots]
    next.splice(at, 0, ...items)
    onSlots(next)
  }
  const copies = (n: number) =>
    insert(
      index + 1,
      Array.from({ length: n }, () => slot ?? null),
    )
  const card = slot ? print.cards[slot.card] : undefined
  const [asking, setAsking] = useState(false)
  const [count, setCount] = useState('1')
  const n = Number(count)
  const valid = Number.isInteger(n) && n >= 1 && n <= 500
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="Slot actions" className={`${controlClass()} bg-surface/90`}>
            <Ellipsis className="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {slot ? (
            <>
              <DropdownMenuLabel className="max-w-56 truncate text-2xs text-ink-faint">
                {card ? (
                  <span className="block min-w-0 truncate">
                    <CardLink card={card} className="text-2xs text-ink-faint hover:underline" />
                  </span>
                ) : null}
              </DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => onArt(index)}>Choose art</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setAsking(true)}>Copy</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => copies(perSheet - 1 - (index % perSheet))}>
                Fill the rest of the sheet
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ) : null}
          <DropdownMenuItem onSelect={() => insert(index, [null])}>Leave a slot empty here</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => onSlots(print.slots.filter((_, i) => i !== index))}>
            <Trash2 />
            {slot ? 'Remove from the print' : 'Remove the empty slot'}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!valid) return
              copies(n)
              setAsking(false)
              setCount('1')
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>
                Copy{' '}
                {card ? (
                  <CardLink card={card} className="hover:underline">
                    {card.name}
                  </CardLink>
                ) : null}
              </AlertDialogTitle>
              <AlertDialogDescription>How many copies? They go right after this card.</AlertDialogDescription>
            </AlertDialogHeader>
            <Input
              className="my-4"
              aria-label="Copies"
              type="number"
              inputMode="numeric"
              min={1}
              max={500}
              autoFocus
              value={count}
              onChange={(e) => setCount(e.target.value)}
            />
            <AlertDialogFooter>
              <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
              <Button type="submit" disabled={!valid}>
                Copy
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/** Silhouette's marks: a filled square top left, L marks top right and bottom left. */
function Marks({ sheet }: { sheet: Sheet }) {
  const inset = sheet.cutting.marks_inset_mm
  const W = sheet.page_width_mm
  const H = sheet.page_height_mm
  const len = MARK_LENGTH_MM
  const thick = MARK_THICK_MM
  return (
    <g fill="black">
      <rect x={inset} y={inset} width={MARK_SQUARE_MM} height={MARK_SQUARE_MM} />
      <rect x={W - inset - len} y={inset} width={len} height={thick} />
      <rect x={W - inset - thick} y={inset} width={thick} height={len} />
      <rect x={inset} y={H - inset - thick} width={len} height={thick} />
      <rect x={inset} y={H - inset - len} width={thick} height={len} />
    </g>
  )
}
