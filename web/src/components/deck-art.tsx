import { ArrowLeft, Crop, Image as ImageIcon, Move, RotateCcw, ZoomIn } from 'lucide-react'
import { useRef, useState } from 'react'

import { Loading } from '@/components/aethertap'
import { MpcChoices, ScryfallChoices } from '@/components/art-dialog'
import { ArtImg } from '@/components/art-img'
import { Choice, Combobox } from '@/components/choice'
import { Clip, Notice, PanelBody, Section, Segmented } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Slider } from '@/components/ui/slider'
import { api } from '@/lib/api'
import {
  FRAME,
  MIN_W,
  crop,
  large,
  placeStyle,
  readArt,
  startCrop,
  writeArt,
  zoom,
  type ArtWindow,
  type Placed,
} from '@/lib/art-crop'
import { leadArt, leadCard, mpcImage, useDeckChange, type Deck } from '@/lib/decks'
import { useCloseWhenDone } from '@/lib/done'
import { cn } from '@/lib/utils'

/** The deck's art in the side column, and the way to choose it. */
export function DeckArtPanel({ deck }: { deck: Deck }) {
  const [open, setOpen] = useState(false)
  const chosen = readArt(deck.cover)?.card
  const card = deck.cards.find((c) => c.card.id === chosen) ?? leadCard(deck.cards)
  return (
    <Section title="Deck art" icon={ImageIcon}>
      <PanelBody className="space-y-2.5 p-3">
        <ArtImg
          src={deck.cover ?? leadArt(deck.cards)}
          window="page"
          className="aspect-[1.75] w-full rounded-card bg-raised object-cover object-[50%_25%]"
        />
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 text-xs text-ink-faint">
            <Clip>{card?.card.name}</Clip>
          </span>
          <Button variant="outline" size="sm" className="max-md:min-h-11" onClick={() => setOpen(true)}>
            <Crop />
            Change
          </Button>
        </div>
      </PanelBody>
      {open ? <DeckArtWindow deck={deck} onClose={() => setOpen(false)} /> : null}
    </Section>
  )
}

const SOURCES = [
  { value: 'scryfall', label: 'Printings' },
  { value: 'mpc', label: 'MPC Autofill' },
] as const

/** Two steps: an art for the deck, from any of its cards, then how it lies in every place it shows. */
function DeckArtWindow({ deck, onClose }: { deck: Deck; onClose: () => void }) {
  const saved = readArt(deck.cover)
  const lead = leadCard(deck.cards)
  const [cardId, setCardId] = useState(
    () => (deck.cards.find((c) => c.card.id === saved?.card) ?? lead ?? deck.cards[0])?.card.id ?? '',
  )
  const [source, setSource] = useState<(typeof SOURCES)[number]['value']>(() =>
    // Deck cards hold no art of their own now, so only a saved scan decides: open as MPC when
    // the saved art is one, else from Scryfall's printings.
    (saved?.src.startsWith('/img/mpc/') ?? false) ? 'mpc' : 'scryfall',
  )
  const [src, setSrc] = useState<string | null>(null)
  const [art, setArt] = useState<Placed | null>(saved)
  const save = useDeckChange(
    deck.id,
    (cover: string) => api<Deck>(`/api/decks/${deck.id}`, { method: 'PATCH', body: { cover } }),
    (d, cover) => ({ ...d, cover: cover || null }),
  )
  useCloseWhenDone(save.isSuccess, onClose)
  const card = deck.cards.find((c) => c.card.id === cardId)?.card
  const pick = (next: string | null) => {
    if (!next) return
    // The art already placed opens as it lies.
    if (art?.src !== next) setArt(null)
    setSrc(next)
  }
  // Commanders first, then every other card once, by name.
  const cards = [...new Map(deck.cards.map((c) => [c.card.id, c])).values()]
    .sort(
      (a, b) =>
        Number(b.board === 'commander') - Number(a.board === 'commander') || a.card.name.localeCompare(b.card.name),
    )
    .map((c) => ({ value: c.card.id, label: c.card.name }))
  const Cards = cards.length > 10 ? Combobox : Choice
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        icon={ImageIcon}
        title="Deck art"
        className="h-[min(45rem,94svh)] max-h-none w-[min(65rem,96vw)] max-w-none max-md:w-full sm:max-w-none"
        bodyClassName="gap-0 overflow-hidden p-0 max-md:pb-0"
      >
        {src === null || !card ? (
          <div className="flex min-h-0 grow flex-col gap-4 overflow-y-auto p-4">
            <div className="flex flex-wrap items-center gap-3">
              <Cards
                label="Card"
                className="h-9 w-80 max-w-full max-md:min-h-11 max-md:w-full"
                value={cardId}
                options={cards}
                onChange={(id) => id && setCardId(id)}
              />
              <Segmented label="Source" value={source} options={SOURCES} onChange={setSource} />
              {deck.cover ? (
                <Button
                  variant="ghost"
                  className="ml-auto max-md:min-h-11"
                  busy={save.isPending}
                  failed={save.isError}
                  onClick={() => save.mutate('')}
                >
                  <RotateCcw />
                  Use automatic
                </Button>
              ) : null}
            </div>
            {card ? (
              source === 'scryfall' ? (
                <ScryfallChoices
                  key={card.id}
                  card={card}
                  slot={{ card: idIn(art?.src) ?? '', face: 0, art: null }}
                  across="lg:grid-cols-5"
                  onPick={(p) => pick(large(p.image))}
                />
              ) : (
                <MpcChoices
                  key={card.id}
                  card={card}
                  slot={{ card: card.id, face: 0, art: scanIn(art?.src) }}
                  across="lg:grid-cols-5"
                  onPick={(scan) => pick(mpcImage(scan, 1200))}
                />
              )
            ) : null}
          </div>
        ) : (
          <Place
            key={src}
            src={src}
            name={deck.name}
            art={art}
            onArt={setArt}
            card={cardId}
            onBack={() => setSrc(null)}
            save={
              <Button
                className="max-md:h-11 max-md:grow"
                disabled={!art}
                busy={save.isPending}
                failed={save.isError}
                busyLabel="Saving"
                doneLabel="Saved"
                onClick={() => art && save.mutate(writeArt({ ...art, card: cardId }))}
              >
                Save
              </Button>
            }
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

/** The printing a Scryfall picture's address names. */
const idIn = (src: string | undefined) => /\/([0-9a-f-]{36})\.\w+/.exec(src ?? '')?.[1]
/** The scan an MPC Autofill picture's address names, as far as the list needs it to mark its own. */
const scanIn = (src: string | undefined) => {
  const id = /^\/img\/mpc\/([^?]+)/.exec(src ?? '')?.[1]
  return id ? { id, name: '', dpi: 0, source: '' } : null
}

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}

/** Dragging the picture inside a box, or pushing it with the arrow keys. `hold` reads where things are
 * when the hand lands and gives back what a move of so many pixels does. */
function useDrag(hold: (box: HTMLElement) => ((dx: number, dy: number) => void) | null) {
  const held = useRef<{ x: number; y: number; move: (dx: number, dy: number) => void } | null>(null)
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      const move = hold(e.currentTarget)
      if (!move) return
      e.currentTarget.setPointerCapture(e.pointerId)
      held.current = { x: e.clientX, y: e.clientY, move }
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) =>
      held.current?.move(e.clientX - held.current.x, e.clientY - held.current.y),
    onPointerUp: () => {
      held.current = null
    },
    onPointerCancel: () => {
      held.current = null
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      const way = ARROWS[e.key]
      if (!way) return
      e.preventDefault()
      hold(e.currentTarget)?.(way[0] * 6, way[1] * 6)
    },
  }
}

/** The second step: the frame that places the art everywhere, and each place, which can be moved alone. */
function Place({
  src,
  name,
  art,
  onArt,
  card,
  onBack,
  save,
}: {
  src: string
  name: string
  art: Placed | null
  onArt: (art: Placed) => void
  card: string
  onBack: () => void
  save: React.ReactNode
}) {
  const [broken, setBroken] = useState(false)
  const drag = useDrag((box) => {
    const picture = box.querySelector('img')?.getBoundingClientRect()
    if (!art || !picture) return null
    return (dx, dy) => onArt(crop(art, { x: art.x - dx / picture.width, y: art.y - dy / picture.height }))
  })
  const look = { art, onArt }
  return (
    <>
      {art ? (
        <div className="grid min-h-0 grow overflow-y-auto max-md:content-start md:grid-cols-[minmax(0,1fr)_22.25rem]">
          <div className="flex min-w-0 flex-col justify-center bg-ground">
            <div
              role="group"
              aria-label="Art, everywhere: drag it, or use the arrow keys"
              tabIndex={0}
              {...drag}
              className="grid cursor-grab touch-none place-items-center overflow-hidden py-9 outline-none select-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset active:cursor-grabbing max-md:py-5"
            >
              {/* No taller than leaves the zoom in view on a short window, such as a tablet's browser. */}
              <div
                className="[container-type:size] relative w-[90%] md:w-[min(82%,(94svh-16.5rem)*1.36)]"
                style={{ aspectRatio: FRAME }}
              >
                <img src={art.src} alt="" draggable={false} style={placeStyle(art)} />
                <span
                  aria-hidden
                  className="absolute inset-0 rounded-card border-2 border-ink shadow-[0_0_0_100vmax_color-mix(in_srgb,var(--color-surface)_74%,transparent)]"
                />
              </div>
            </div>
            <div className="relative space-y-1 bg-ground px-[9%] pt-2 pb-3 max-md:px-5 max-md:pb-1">
              <div className="flex items-center gap-3 text-xs text-ink-dim">
                <ZoomIn aria-hidden className="size-4 shrink-0 text-ink-faint" />
                Zoom
                <Slider
                  aria-label="Zoom"
                  min={0}
                  max={1 - MIN_W}
                  step={0.005}
                  value={[1 - art.w]}
                  onValueChange={([v]) => onArt(zoom(art, 1 - (v ?? 0)))}
                />
              </div>
              <p className="text-xs text-ink-faint max-md:hidden">
                The frame places the art everywhere. Drag a window on the right to place it there alone.
              </p>
            </div>
          </div>
          <div className="grid content-between gap-3 border-line p-4 max-md:grid-cols-2 max-md:border-t max-md:py-2 md:border-l">
            <Pane {...look} art={art} window="list" title="Deck list">
              <span className="flex items-center gap-3 p-2">
                <ArtImg src={writeArt(art)} window="list" className="h-10 w-14 shrink-0 rounded-md" />
                <span className="min-w-0 truncate text-sm font-medium text-ink">{name}</span>
              </span>
            </Pane>
            <Pane {...look} art={art} window="page" title="Deck page">
              <span className="relative block h-22 max-md:h-16 md:[@media(max-height:48rem)]:h-18">
                <ArtImg src={writeArt(art)} window="page" className="absolute inset-0 size-full" />
                <span className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/45 to-black/20" />
                <span className="absolute inset-x-3 bottom-2 truncate text-lg font-semibold text-white max-md:text-sm">
                  {name}
                </span>
              </span>
            </Pane>
            <Pane {...look} art={art} window="home" title="Home">
              <span className="relative block h-29 max-md:h-25 md:[@media(max-height:48rem)]:h-21">
                <ArtImg src={writeArt(art)} window="home" className="absolute inset-y-0 right-0 h-full w-[68%]" />
                <span className="absolute inset-0 bg-linear-to-r from-surface from-32% via-surface/85 via-45% to-transparent to-78%" />
                <span className="absolute inset-y-0 left-3 flex w-[46%] items-center text-lg font-bold text-ink max-md:text-sm">
                  <span className="line-clamp-3">{name}</span>
                </span>
              </span>
            </Pane>
            <Pane {...look} art={art} window="seat" title="Game seat">
              <span className="relative grid h-36 place-items-center max-md:h-25 md:[@media(max-height:48rem)]:h-25">
                <ArtImg src={writeArt(art)} window="seat" className="art-grey absolute inset-0 size-full" />
                <span className="absolute inset-0 bg-surface/70" />
                <span className="relative font-life text-[5rem] leading-none font-semibold text-ink max-md:text-[3.75rem]">
                  40
                </span>
              </span>
            </Pane>
          </div>
        </div>
      ) : broken ? (
        <div className="grow p-4">
          <Notice tone="bad">This art did not load</Notice>
        </div>
      ) : (
        <>
          <Loading size="panel" label="Opening the art" className="grow" />
          {/* How tall the picture is tells where its art starts. */}
          <img
            src={src}
            alt=""
            className="hidden"
            onError={() => setBroken(true)}
            onLoad={(e) => {
              const ratio = e.currentTarget.naturalHeight / e.currentTarget.naturalWidth
              onArt({ src, ...startCrop(src, ratio), at: {}, card })
            }}
          />
        </>
      )}
      <div className="flex items-center justify-between gap-2 border-t border-line bg-raised/40 px-4 py-3 max-md:pb-[calc(0.75rem+var(--edge-bottom))]">
        <Button variant="outline" className="max-md:h-11" onClick={onBack}>
          <ArrowLeft />
          Other art
        </Button>
        {save}
      </div>
    </>
  )
}

/** One place the art shows in. It follows the frame until the art is dragged here; then it keeps its
 * own spot, wears a violet edge and offers the way back. */
function Pane({
  art,
  onArt,
  window,
  title,
  children,
}: {
  art: Placed
  onArt: (art: Placed) => void
  window: ArtWindow
  title: string
  children: React.ReactNode
}) {
  const moved = Boolean(art.at[window])
  const drag = useDrag((pane) => {
    const img = pane.querySelector('img')
    const picture = img?.getBoundingClientRect()
    const box = img?.parentElement?.getBoundingClientRect()
    if (!picture || !box) return null
    // The middle of the box, kept far enough from the picture's edges that the box stays full.
    const along = (start: number, size: number, from: number, whole: number, d: number) => {
      const half = size / 2 / whole
      return Math.min(1 - half, Math.max(half, (start + size / 2 - from - d) / whole))
    }
    return (dx, dy) =>
      onArt({
        ...art,
        at: {
          ...art.at,
          [window]: {
            x: along(box.left, box.width, picture.left, picture.width, dx),
            y: along(box.top, box.height, picture.top, picture.height, dy),
          },
        },
      })
  })
  const follow = () => {
    const at = { ...art.at }
    delete at[window]
    onArt({ ...art, at })
  }
  return (
    <div className="min-w-0">
      <div className="flex h-7 items-center gap-1.5 text-2xs text-ink-dim max-md:h-11">
        <Move aria-hidden className="size-3 text-ink-faint" />
        {title}
        {moved ? (
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto size-7 max-md:size-11"
            aria-label={`${title}: follow the frame`}
            onClick={follow}
          >
            <RotateCcw />
          </Button>
        ) : null}
      </div>
      <button
        type="button"
        aria-label={`${title}: drag the art, or use the arrow keys`}
        {...drag}
        className={cn(
          'block w-full cursor-grab touch-none overflow-hidden rounded-card border bg-surface text-left select-none focus-visible:outline-2 focus-visible:outline-accent active:cursor-grabbing',
          moved ? 'border-accent' : 'border-line',
        )}
      >
        {children}
      </button>
    </div>
  )
}
