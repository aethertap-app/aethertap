import {
  ArrowLeft,
  ChevronRight,
  Crown,
  Flag,
  GalleryVerticalEnd,
  HeartPulse,
  Layers,
  Minus,
  Plus,
  RotateCcw,
  User,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'

import { Check } from '@/components/layout'
import { ManaGlyph } from '@/components/mana-glyph'
import { SeatDeck } from '@/components/seat-deck'
import { SelGlyph } from '@/components/sel-glyph'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { artOf } from '@/lib/art-crop'
import {
  claimSeat,
  commanderText,
  CUSTOM_NAME_MAX,
  emptyMana,
  forfeit,
  MANA_COLORS,
  setLife,
  setMarker,
  unclaimSeat,
  useGameDecks,
  type CounterKind,
  type Game,
  type GameFormat,
  type Seat,
  type SeatClaim,
  type SeatWho,
} from '@/lib/game'
import {
  addAtOne,
  damageName,
  damageSels,
  seatBadges,
  selKey,
  selName,
  selValue,
  stepSel,
  takeOff,
  useDragScroll,
  type TileSel,
} from '@/lib/game-table'
import { freeSpan, TILE_PAD, type Hole } from '@/lib/game-tile'
import { nameColour, usePlayers } from '@/lib/players'
import { cn } from '@/lib/utils'
import { windowHeaderClass, windowIconClass, windowTitleClass } from '@/lib/window'
import { CommanderSearch } from '@/pages/games'

type Turn = 0 | 90 | 180 | 270

/** The header's height: its 44 px buttons. */
const HEADER_H = 44

/** What every window of a tile is given: where it stands, and what it may change. */
export interface TileWindowProps {
  seat: Seat
  seats: Seat[]
  index: number
  rotate: Turn
  /** The middle button's hole, in the tile's axes: the header and the last row keep clear of it. */
  hole: Hole
  onClose: () => void
  onCounter: (change: (game: Game) => Game) => void
  /** The fade while it shows and as it leaves. */
  animClass?: string
}

/** The app's window, filling a tile and turned with it, so it faces its player: the tinted bar with its
 * violet icon, the small capitals and the X, then a part that scrolls. The bar keeps clear of the middle
 * button: it steps aside from a corner, and the title stops short of one in the middle. */
function TileWindow({
  rotate,
  hole,
  icon: Icon,
  title,
  closeLabel,
  onBack,
  onClose,
  animClass,
  children,
}: Pick<TileWindowProps, 'rotate' | 'hole' | 'onClose' | 'animClass'> & {
  icon: LucideIcon
  title: string
  closeLabel: string
  /** Goes back from a step to the window's first page; undefined on that page. */
  onBack?: () => void
  children: ReactNode
}) {
  const swap = rotate === 90 || rotate === 270
  // Drag to scroll while the tile is turned: Chrome on Android will not touch scroll a box inside a
  // rotated parent.
  const scrollRef = useDragScroll(rotate)
  const span = freeSpan(hole, 0, HEADER_H)
  const notched = hole.x > hole.w * 0.2 && hole.x < hole.w * 0.8 && span.right - span.left < hole.w * 0.6
  const below = hole.y > hole.h / 2 ? Math.max(0, hole.h - hole.y + hole.r) : 0
  return (
    <div
      className="pointer-events-none absolute top-1/2 left-1/2 z-20"
      style={{
        width: swap ? '100cqh' : '100cqw',
        height: swap ? '100cqw' : '100cqh',
        transform: `translate(-50%, -50%) rotate(${rotate}deg)`,
      }}
    >
      <div
        className={cn(
          'pointer-events-auto absolute inset-0 flex flex-col overflow-hidden rounded-card border border-line bg-surface text-ink',
          animClass,
        )}
        style={{ containerType: 'size' }}
      >
        <div
          data-slot="window-header"
          className={cn(windowHeaderClass, 'gap-2 border-b border-line py-0')}
          style={{
            paddingLeft: notched ? (onBack ? 0 : 16) : span.left - TILE_PAD + (onBack ? 0 : 16),
            paddingRight: notched ? 0 : hole.w - TILE_PAD - span.right,
          }}
        >
          {onBack ? (
            <button type="button" aria-label="Back" onClick={onBack} className={headerButton}>
              <ArrowLeft className="size-4" aria-hidden />
            </button>
          ) : (
            <Icon className={windowIconClass} aria-hidden />
          )}
          <h3 className={windowTitleClass} style={notched ? { maxWidth: span.right - (onBack ? 52 : 38) } : undefined}>
            {title}
          </h3>
          <button type="button" aria-label={closeLabel} onClick={onClose} className={cn(headerButton, 'ml-auto')}>
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 touch-pan-y overflow-x-hidden overflow-y-auto px-3 py-2.5"
          style={{ paddingBottom: below || undefined, ...(rotate !== 0 ? { touchAction: 'none' } : {}) }}
        >
          {children}
        </div>
      </div>
    </div>
  )
}

const headerButton =
  'grid size-11 shrink-0 place-items-center rounded-xs opacity-70 hover:opacity-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent'

/** One large row of the player's window: what is set now, what a tap changes, and the way there. */
function StepRow({
  icon: Icon,
  title,
  sub,
  onClick,
}: {
  icon: LucideIcon
  title: string
  sub: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={`${sub}, now ${title}`}
      onClick={onClick}
      className="flex h-14 w-full min-w-0 items-center gap-2.5 rounded-lg bg-raised px-3 text-left hover:bg-accent/15 focus-visible:outline-2 focus-visible:outline-accent"
    >
      <Icon className="size-4.5 shrink-0 text-accent" aria-hidden />
      <span className="grid min-w-0 flex-1">
        <span className="truncate text-sm font-semibold">{title}</span>
        <span className="truncate text-xs text-ink-dim">{sub}</span>
      </span>
      <ChevronRight className="size-4 shrink-0" aria-hidden />
    </button>
  )
}

/** One of the player's switches: Monarch, Initiative, Forfeit. */
function Toggle({ on, onClick, children }: { on?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        'flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg border px-1 text-sm focus-visible:outline-2 focus-visible:outline-accent [&_svg]:size-4 [&_svg]:shrink-0',
        on ? 'border-accent bg-accent/25' : 'border-line-strong hover:bg-accent/15',
      )}
    >
      {children}
    </button>
  )
}

/** The player's own window, from the name on their tile: who plays, with which deck,
 * the two marks the table shares, Forfeit, and the life typed as a number. An unclaimed seat opens on who
 * plays. */
export function PlayerWindow({
  monarch,
  initiative,
  ...props
}: TileWindowProps & { monarch: boolean; initiative: boolean }) {
  const { seat, seats, index, onClose, onCounter } = props
  const players = usePlayers()
  const decks = useGameDecks()
  const users = players.data?.users ?? []
  const [step, setStep] = useState<'player' | 'deck' | 'life' | null>(seat.who === null ? 'player' : null)
  // The name being typed for a new guest, and the life being typed.
  const [guest, setGuest] = useState('')
  const guestName = guest.trim()
  const guestValid = guestName !== '' && guestName.length <= 32
  const [life, setLifeText] = useState(String(seat.life))
  const lifeValue = Number(life)
  const lifeValid = life.trim() !== '' && Number.isInteger(lifeValue) && Math.abs(lifeValue) <= 999
  /** Claims this seat for `who` under `name`, with whatever a claim carries. */
  const claim = (who: SeatWho, name: string, extra: Partial<SeatClaim> = {}) =>
    onCounter((g) => claimSeat(g, index, { who, name, deck: null, commanders: [], art: null, ...extra }))
  /** The other seat a user already sits in, or -1. */
  const seatedAt = (id: number) => seats.findIndex((s, j) => j !== index && s.who?.kind === 'user' && s.who.id === id)
  const deckName = seat.deck?.name ?? (commanderText(seat.commanders) || 'No deck')
  const title =
    step === 'player'
      ? 'Who plays here?'
      : step === 'deck'
        ? 'Deck'
        : step === 'life'
          ? 'Life'
          : `${seat.name} · ${seat.out ? 'dead' : seat.life}`
  return (
    <TileWindow
      {...props}
      // Each step starts at its top.
      key={step ?? 'home'}
      icon={User}
      title={title}
      closeLabel={`Close the settings of ${seat.name}`}
      onBack={step === null ? undefined : () => setStep(null)}
    >
      {step === 'player' ? (
        // Every Aethertap user, one already at another seat with its number; a guest, named here for this
        // game only; and Unclaim.
        <div className="space-y-2">
          <ul className="divide-y divide-line">
            {users.map((u) => {
              const on = seat.who?.kind === 'user' && seat.who.id === u.id
              const at = seatedAt(u.id)
              return (
                <li key={u.id}>
                  <button
                    type="button"
                    aria-pressed={on}
                    disabled={at !== -1}
                    onClick={() => {
                      // The player already here keeps their deck.
                      if (!on) claim({ kind: 'user', id: u.id }, u.username)
                      setStep(null)
                    }}
                    className="flex min-h-11 w-full items-center gap-2.5 px-1 py-2 text-left text-sm disabled:opacity-50"
                  >
                    <Check on={on} />
                    <span className="truncate font-medium">{u.username}</span>
                    <span className="ml-auto shrink-0 text-xs text-ink-faint">
                      {at === -1 ? 'Aethertap user' : `Seat ${at + 1}`}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (!guestValid) return
              // The guest takes the colour their name gives; a new name for the guest who already sits
              // here keeps the commander they picked.
              claim({ kind: 'guest' }, guestName, {
                colour: nameColour(guestName),
                ...(seat.who?.kind === 'guest' ? { commanders: seat.commanders, art: seat.art } : {}),
              })
              setGuest('')
              setStep(null)
            }}
          >
            <Input
              aria-label="New guest name"
              className="h-11 grow text-sm max-md:text-base"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="New guest"
              value={guest}
              onChange={(e) => setGuest(e.target.value)}
            />
            <Button type="submit" variant="outline" className="h-11" disabled={!guestValid}>
              Add
            </Button>
          </form>
          {seat.who !== null ? (
            <Button variant="outline" className="h-11" onClick={() => onCounter((g) => unclaimSeat(g, index))}>
              Unclaim
            </Button>
          ) : null}
        </div>
      ) : step === 'deck' ? (
        // The player's own deck or one borrowed; with no deck, a commander searched here and kept for this
        // seat and this game only.
        <SeatDeck
          decks={decks.data ?? []}
          user={seat.who?.kind === 'user' ? seat.who.id : null}
          deck={seat.deck?.id ?? null}
          onPick={(d) => {
            if (seat.who === null) return
            claim(seat.who, seat.name, {
              deck: d ? { id: d.deck_id, name: d.name } : null,
              commanders: d?.commanders ?? [],
              art: d?.art ?? null,
            })
            if (d) setStep(null)
          }}
        >
          <CommanderSearch
            current={seat.deck === null ? commanderText(seat.commanders) : ''}
            onPick={(card) => {
              if (seat.who === null) return
              claim(seat.who, seat.name, { commanders: [card.name], art: artOf(card.image) })
              setStep(null)
            }}
            onRemove={() => {
              if (seat.who !== null) claim(seat.who, seat.name)
            }}
          />
        </SeatDeck>
      ) : step === 'life' ? (
        // One life change in the history, whatever the number.
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (!lifeValid) return
            onCounter((g) => setLife(g, index, lifeValue))
            onClose()
          }}
        >
          <Input
            type="number"
            inputMode="numeric"
            autoFocus
            aria-label={`Life for ${seat.name}`}
            className="h-11 grow max-md:text-base"
            value={life}
            onChange={(e) => setLifeText(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
          />
          <Button type="submit" className="h-11" disabled={!lifeValid}>
            Set
          </Button>
        </form>
      ) : (
        <div className="flex flex-col gap-2">
          <StepRow icon={User} title={seat.name} sub="Change the player" onClick={() => setStep('player')} />
          {/* Nobody to play a deck yet: who plays comes first. */}
          {seat.who !== null ? (
            <StepRow icon={GalleryVerticalEnd} title={deckName} sub="Change the deck" onClick={() => setStep('deck')} />
          ) : null}
          <div className="flex gap-1.5">
            <Toggle on={monarch} onClick={() => onCounter((g) => setMarker(g, 'monarch', monarch ? null : index))}>
              <Crown aria-hidden />
              <span className="truncate">Monarch</span>
            </Toggle>
            <Toggle
              on={initiative}
              onClick={() => onCounter((g) => setMarker(g, 'initiative', initiative ? null : index))}
            >
              <ManaGlyph name="initiative" />
              <span className="truncate">Initiative</span>
            </Toggle>
            {seat.out ? null : (
              <Toggle
                onClick={() => {
                  onCounter((g) => forfeit(g, index))
                  onClose()
                }}
              >
                <Flag aria-hidden />
                <span className="truncate">Forfeit</span>
              </Toggle>
            )}
          </div>
          {seat.out ? null : (
            <StepRow
              icon={HeartPulse}
              title={String(seat.life)}
              sub="Type the life"
              onClick={() => {
                setLifeText(String(seat.life))
                setStep('life')
              }}
            />
          )}
        </div>
      )}
    </TileWindow>
  )
}

/** The counters the window offers, in its Add grid's order: the common ones first. */
const ADD_KINDS: readonly CounterKind[] = [
  'poison',
  'energy',
  'experience',
  'treasure',
  'tax',
  'clue',
  'food',
  'rad',
  'shield',
  'stun',
  'acorn',
  'blood',
  'oil',
  'custom',
]

const heading = 'mt-2 mb-1 text-2xs tracking-wide text-ink-faint uppercase'
const addButton =
  'grid size-11 shrink-0 place-items-center rounded-lg border border-line text-ink-dim hover:border-accent/60 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent'
const stepButton =
  'grid size-11 shrink-0 place-items-center rounded-lg border border-line-strong bg-raised text-ink-dim hover:text-ink focus-visible:outline-2 focus-visible:outline-accent active:bg-accent/25'

/** The tile's counter window, behind the d20 and +N: each counter in use with its
 * - and + and its number, then every other one as a glyph; one tap adds it at 1. At 0 the - takes the
 * counter off the tile. Commander damage stands on the tile itself, and here only where the tile had no
 * room for it, or where the game is not a commander game and someone turns it on. */
export function CounterWindow({
  palette,
  format,
  unseen,
  ...props
}: TileWindowProps & {
  palette: string[]
  format: GameFormat
  /** The commander damage the tile had no room for as the window opened. */
  unseen: readonly string[]
}) {
  const { seat, seats, index, onCounter } = props
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const nameValid = name.trim() !== '' && name.trim().length <= CUSTOM_NAME_MAX
  const [clearing, setClearing] = useState(false)
  // Kept from the opening, so no row leaves under the finger when the tile finds room for it.
  const [kept] = useState(unseen)
  const commander = format === 'commander'
  const badges = seatBadges(seats, index, format)
  const rows = badges.filter((sel) => sel.kind !== 'damage' || !commander || kept.includes(selKey(sel)))
  const off: TileSel[] = ADD_KINDS.filter((kind) => !seat.counters.some((c) => c.kind === kind)).map((counter) => ({
    kind: 'counter',
    counter,
  }))
  const shown = new Set(badges.map(selKey))
  const damage = commander ? [] : damageSels(seats, index).filter((sel) => !shown.has(selKey(sel)))
  const mana = MANA_COLORS.filter((color) => !seat.pool.includes(color))
  const holdsMana = MANA_COLORS.some((color) => seat.mana[color] > 0)
  const nameOf = (sel: TileSel) =>
    sel.kind === 'damage' ? damageName(seats, sel.from, sel.commander) : selName(seat, seats, sel)
  const add = (sel: TileSel) => (
    <button
      key={selKey(sel)}
      type="button"
      aria-label={`Add ${nameOf(sel)} for ${seat.name}`}
      title={nameOf(sel)}
      onClick={() => {
        if (sel.kind === 'counter' && sel.counter === 'custom') setNaming(true)
        else onCounter((g) => addAtOne(g, index, sel))
      }}
      className={addButton}
    >
      <SelGlyph seats={seats} sel={sel} palette={palette} size="1.125rem" />
    </button>
  )
  const clearable = badges.filter((sel) => sel.kind !== 'damage')
  return (
    <TileWindow
      {...props}
      icon={Layers}
      title={`${seat.name}’s counters`}
      closeLabel={`Close the counters of ${seat.name}`}
    >
      {rows.length === 0 ? <p className="my-1.5 text-sm text-ink-faint">No counters yet.</p> : null}
      <div className="flex flex-col gap-1">
        {rows.map((sel) => {
          const value = selValue(seat, sel)
          const label = nameOf(sel)
          const stays = sel.kind === 'damage' && commander
          // A tax row at 0 offers its X only when every tax of the seat is 0: taking one row off
          // never changes the other's number. Otherwise a disabled minus stands there.
          const taxFree = sel.kind !== 'counter' || sel.counter !== 'tax' || seat.tax.every((t) => t === 0)
          return (
            <div key={selKey(sel)} className="flex h-11 items-center gap-2">
              <span className="grid w-6 shrink-0 place-items-center">
                <SelGlyph seats={seats} sel={sel} palette={palette} size="1.125rem" />
              </span>
              <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
              {value === 0 && !stays && taxFree ? (
                <button
                  type="button"
                  aria-label={`Take ${label} off the tile of ${seat.name}`}
                  onClick={() => onCounter((g) => takeOff(g, index, sel))}
                  className={stepButton}
                >
                  <X className="size-4" aria-hidden />
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={`Take one ${label} away from ${seat.name}`}
                  disabled={value === 0}
                  onClick={() => onCounter((g) => stepSel(g, index, sel, -1))}
                  className={cn(stepButton, 'disabled:opacity-40')}
                >
                  <Minus className="size-4" aria-hidden />
                </button>
              )}
              <span className="w-8 shrink-0 text-center font-life text-xl leading-none font-bold">{value}</span>
              <button
                type="button"
                aria-label={`Add one ${label} for ${seat.name}`}
                onClick={() => onCounter((g) => stepSel(g, index, sel, 1))}
                className={stepButton}
              >
                <Plus className="size-4" aria-hidden />
              </button>
            </div>
          )
        })}
      </div>
      <h4 className={heading}>Add</h4>
      {naming ? (
        // The player's own counter asks its name before it goes on.
        <form
          className="mb-1.5 flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (!nameValid) return
            onCounter((g) => addAtOne(g, index, { kind: 'counter', counter: 'custom' }, name))
            setNaming(false)
            setName('')
          }}
        >
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="1 to 16 characters"
            aria-label="The custom counter's name"
            className="h-11 min-w-0 flex-1 max-md:text-base"
            autoFocus
          />
          <Button type="submit" className="h-11" disabled={!nameValid}>
            Add
          </Button>
          <Button variant="outline" className="h-11" onClick={() => setNaming(false)}>
            Cancel
          </Button>
        </form>
      ) : null}
      <div className="flex flex-wrap gap-1.5">{[...off, ...damage].map(add)}</div>
      <h4 className={heading}>Mana pool</h4>
      <div className="flex flex-wrap gap-1.5">
        {mana.map((color) => add({ kind: 'pool', color }))}
        {holdsMana ? (
          <Button variant="outline" className="h-11" onClick={() => onCounter((g) => emptyMana(g, index))}>
            <RotateCcw aria-hidden />
            Empty
          </Button>
        ) : null}
      </div>
      {clearable.length > 0 ? (
        <Button
          variant="ghost"
          className={cn('mt-2 h-11', clearing ? 'text-bad' : 'text-ink-dim')}
          onClick={() => {
            if (clearing) for (const sel of clearable) onCounter((g) => takeOff(g, index, sel))
            setClearing(!clearing)
          }}
        >
          {clearing ? 'Tap again to take every counter off' : 'Clear counters'}
        </Button>
      ) : null}
    </TileWindow>
  )
}
