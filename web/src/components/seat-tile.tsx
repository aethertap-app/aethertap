import { ChevronDown, Crown, HeartPulse, Minus, Plus, SkipForward } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { ArtImg } from '@/components/art-img'
import { ManaGlyph } from '@/components/mana-glyph'
import { SelGlyph } from '@/components/sel-glyph'
import { CounterWindow, PlayerWindow } from '@/components/tile-windows'
import { declareDeath, setOut, type Game, type GameFormat, type Seat } from '@/lib/game'
import {
  CHANGE_EXIT_MS,
  damageName,
  isLowLife,
  keyClick,
  needsUnderline,
  OPENING_COUNT_MS,
  outReason,
  PANEL_EXIT_MS,
  rollUp,
  seatBadges,
  selKey,
  selName,
  selValue,
  shouldTickLife,
  stepSel,
  tickDirection,
  useExitPhase,
  type TileSel,
} from '@/lib/game-table'
import { chipWidth, planTile, type Hole } from '@/lib/game-tile'
import { colourHex, seatPalette } from '@/lib/players'
import { cn } from '@/lib/utils'

/** How long the orange light lasts as a turn starts, as `.turn-light` and `.line-away` are timed. */
const TURN_LIGHT_MS = 2400

/** How long an opened counter waits for another tap before the row comes back. */
const OPEN_MS = 1500

/** A tile before the table is measured, and in a test: roomy, with the middle button nowhere near. */
const UNMEASURED: Hole = { x: -999, y: -999, r: 0, w: 420, h: 390 }

/** Something smaller than 44 px with a 44 px place to tap round it. */
const HIT =
  "relative before:absolute before:top-1/2 before:left-1/2 before:size-11 before:-translate-x-1/2 before:-translate-y-1/2 before:content-['']"
/** The same for something wider than that: only its height grows. */
const HIT_TALL =
  "relative before:absolute before:inset-x-0 before:top-1/2 before:h-11 before:-translate-y-1/2 before:content-['']"
const FOCUS = 'focus-visible:outline-2 focus-visible:outline-accent'

/** One seat's tile: the commander's art under dark plum, the player's
 * colour along its edge, the life as large as the tile lets it be, the name on a pill at the top and the
 * counters along the foot. Half the tile takes a life and half gives one. The name opens the player's
 * window and the d20 the counters', both on the tile itself. It is turned so its foot faces its player,
 * and a round hole is cut out of it where the middle button sits. */
export function SeatTile({
  seat,
  seats,
  index,
  format,
  rotate,
  roll,
  countUp,
  highest,
  dimmed,
  waiting,
  active,
  turn,
  onPassTurn,
  lifeBefore,
  hole: measured,
  monarch,
  initiative,
  openPanel,
  onOpenPanel,
  onPress,
  onTap,
  onPressEnd,
  onPressCancel,
  onCounter,
  watching = false,
}: {
  seat: Seat
  seats: Seat[]
  index: number
  format: GameFormat
  rotate: 0 | 90 | 180 | 270
  /** The seat's high roll, in the life's place while it shows. */
  roll: number | null
  /** Whether the opening's roll counts up to its real value: the first time it shows, never on a reload. */
  countUp: boolean
  highest: boolean
  /** While the high roll shows, every tile but the highest goes dark. */
  dimmed: boolean
  /** While the opening waits for the play button: no life, no counters, no turn. */
  waiting: boolean
  active: boolean
  turn: number
  onPassTurn: () => void
  /** The life the running change started from, while one runs. */
  lifeBefore: number | undefined
  hole: Hole | null
  monarch: boolean
  initiative: boolean
  openPanel: 'profile' | 'counters' | null
  /** Opens one of the tile's windows, or closes the open one with null. */
  onOpenPanel: (seat: number, which: 'profile' | 'counters' | null) => void
  onPress: (seat: number, pointerId: number, delta: number) => void
  onTap: (seat: number, delta: number) => void
  onPressEnd: (pointerId: number) => void
  onPressCancel: (pointerId: number) => void
  onCounter: (change: (game: Game) => Game) => void
  /** The tile as someone watching sees it: drawn the same, with nothing on it to tap. */
  watching?: boolean
}) {
  const swap = rotate === 90 || rotate === 270
  const hole = measured ?? UNMEASURED
  // The seats' colours spread against each other, so no two tiles at the table sit close in hue.
  const palette = useMemo(() => seatPalette(seats), [seats])
  const colour = palette[index] ?? colourHex(seat.colour)
  const playing = !waiting && !seat.out
  const low = isLowLife(seat) && !waiting && roll === null

  // ---- the turn's light: once as a turn starts, so never for the turn the table opened on
  const turnNow = active && playing ? turn : null
  const [litTurn, setLitTurn] = useState(turnNow)
  useEffect(() => {
    if (turnNow === null) return
    const timer = setTimeout(() => setLitTurn(turnNow), TURN_LIGHT_MS)
    return () => clearTimeout(timer)
  }, [turnNow])
  const lit = turnNow !== null && turnNow !== litTurn && roll === null

  // ---- the life's roll as it changes, throttled so a hold repeating does not stutter it
  const [tick, setTick] = useState<{ dir: 'up' | 'down'; n: number } | null>(null)
  const lastTickAt = useRef(0)
  const prevLife = useRef(seat.life)
  useEffect(() => {
    const prev = prevLife.current
    prevLife.current = seat.life
    const now = Date.now()
    if (!shouldTickLife(prev, seat.life, now, lastTickAt.current)) return
    lastTickAt.current = now
    const dir = tickDirection(prev, seat.life) ?? 'up'
    setTick((t) => ({ dir, n: (t?.n ?? 0) + 1 }))
  }, [seat.life])

  // ---- the opening's roll counts up the first time it shows; the winner's ring waits for it
  const [countRun, setCountRun] = useState<{ roll: number; value: number } | null>(null)
  useEffect(() => {
    if (roll === null || !countUp) return
    const start = Date.now()
    let raf = 0
    const step = () => {
      const p = Math.min(1, (Date.now() - start) / OPENING_COUNT_MS)
      setCountRun({ roll, value: rollUp(roll, p) })
      if (p < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [roll, countUp])
  const counting = countUp && roll !== null && (countRun === null || countRun.roll !== roll || countRun.value < roll)
  // Before the first frame the count starts at 1, so the real roll never flashes before it.
  const rollShown =
    countRun !== null && countRun.roll === roll ? countRun.value : countUp && roll !== null ? 1 : (roll ?? 0)

  // ---- the running change: what it last was stays while it fades
  const change = lifeBefore === undefined ? 0 : seat.life - lifeBefore
  const changePhase = useExitPhase(change !== 0, CHANGE_EXIT_MS)
  const [trail, setTrail] = useState({ change, from: lifeBefore ?? 0 })
  if (change !== 0 && (trail.change !== change || trail.from !== lifeBefore)) {
    setTrail({ change, from: lifeBefore ?? 0 })
  }

  // ---- an opened counter: alone on the foot until 1.5 s pass with no tap on it
  const tileRef = useRef<HTMLDivElement | null>(null)
  const openRef = useRef<HTMLDivElement | null>(null)
  const [opened, setOpened] = useState<{ key: string; taps: number } | null>(null)
  const badges = waiting ? [] : seatBadges(seats, index, format)
  const open = playing && opened !== null ? (badges.find((sel) => selKey(sel) === opened.key) ?? null) : null
  const isOpen = open !== null
  useEffect(() => {
    if (opened === null) return
    const timer = setTimeout(() => setOpened(null), OPEN_MS)
    return () => clearTimeout(timer)
  }, [opened])
  useEffect(() => {
    if (!isOpen) return
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || openRef.current?.contains(e.target)) return
      setOpened(null)
      // On this tile's own halves the tap only closes it. Another player's tap still does its work.
      if (e.target.closest('[data-life]') && tileRef.current?.contains(e.target)) e.stopPropagation()
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [isOpen])
  /** One step on the opened counter; the wait for the row starts over. */
  const step = (sel: TileSel, delta: number) => {
    onCounter((g) => stepSel(g, index, sel, delta))
    setOpened({ key: selKey(sel), taps: (opened?.taps ?? 0) + 1 })
  }

  // ---- the tile's window: what it last was stays while it fades, and a tap beside it closes it
  const close = useCallback(() => onOpenPanel(index, null), [onOpenPanel, index])
  const panelPhase = useExitPhase(openPanel !== null, PANEL_EXIT_MS)
  const [panelTrail, setPanelTrail] = useState(openPanel)
  if (openPanel !== null && panelTrail !== openPanel) setPanelTrail(openPanel)
  const shownPanel = openPanel ?? (panelPhase === 'closed' ? null : panelTrail)
  const panelRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (openPanel === null) return
    const onPointer = (e: PointerEvent) => {
      const t = e.target
      if (t instanceof Node && panelRef.current?.contains(t)) return
      // Another tile's window button: each player keeps their own window open.
      if (t instanceof Element && t.closest('[data-panel-keep]') !== null) return
      close()
    }
    window.addEventListener('pointerdown', onPointer)
    return () => window.removeEventListener('pointerdown', onPointer)
  }, [openPanel, close])
  // The tenth poison counted in the counters' window ends the seat: its tile says so at once.
  useEffect(() => {
    if (seat.out && openPanel === 'counters') close()
  }, [seat.out, openPanel, close])

  // ---- where everything sits
  const shown = roll ?? seat.life
  const declaring = playing && !watching && roll === null && seat.life <= 0
  const passing = active && !waiting
  const compactTile = hole.w < 300 || hole.h < 230
  // Too low for the skull over the reason and Revive: there it stands in the reason's pill.
  const lowTile = hole.h < 180
  const plan = planTile(hole, {
    counters: badges.map((sel) => chipWidth(sel, selValue(seat, sel), compactTile)),
    pass: passing,
    declare: declaring,
    digits: String(shown).length,
  })
  const unseen = badges.slice(badges.length - plan.hidden).map(selKey)
  const why = outReason(seat, seats)
  const mask = measured
    ? `radial-gradient(circle ${hole.r}px at ${hole.x}px ${hole.y}px, transparent ${hole.r - 1}px, black ${hole.r + 1}px)`
    : undefined

  const passButton = watching ? (
    <span
      className="pill-in ml-auto flex shrink-0 items-center rounded-full bg-accent px-3 text-sm font-semibold whitespace-nowrap text-primary-foreground"
      style={{ height: plan.rowH }}
    >
      Turn {turn}
    </span>
  ) : (
    <button
      type="button"
      aria-label={`Pass the turn, now turn ${turn} on ${seat.name}`}
      onClick={onPassTurn}
      className={cn(
        'pill-in ml-auto flex shrink-0 items-center gap-1.5 rounded-full bg-accent px-3 text-sm font-semibold whitespace-nowrap text-primary-foreground hover:bg-accent-hi',
        HIT_TALL,
        FOCUS,
      )}
      style={{ height: plan.rowH }}
    >
      <SkipForward className="size-3.5 shrink-0" aria-hidden />
      {plan.shortPass ? `Turn ${turn}` : `Pass turn ${turn}`}
    </button>
  )
  const windowProps = {
    seat,
    seats,
    index,
    rotate,
    hole,
    onClose: close,
    onCounter,
    panelRef,
    animClass: panelPhase === 'closing' ? 'panel-out' : 'panel-in',
  }
  // The tile of someone watching is out of reach as a whole, so its words are said beside it.
  const said = [
    `${seat.name}, ${seat.out ? (why ? `dead, ${why}` : 'dead') : waiting ? 'waiting for the game to start' : `${seat.life} life`}`,
    passing ? `their turn, turn ${turn}` : null,
    monarch ? 'Monarch' : null,
    initiative ? 'Initiative' : null,
    ...(seat.out ? [] : badges)
      .filter((sel) => selValue(seat, sel) > 0)
      .map((sel) => `${nameOf(sel)} ${selValue(seat, sel)}`),
  ]
    .filter(Boolean)
    .join(', ')
  return (
    <>
      {watching ? <p className="sr-only">{said}</p> : null}
      <div
        ref={tileRef}
        // Under an open window, and for someone watching, the tile's own controls take no taps and no focus.
        inert={watching || shownPanel !== null}
        className="absolute top-1/2 left-1/2 overflow-hidden rounded-card"
        style={{
          borderRadius: hole.corners ? cornerRadii(hole.corners, 0) : undefined,
          width: swap ? '100cqh' : '100cqw',
          height: swap ? '100cqw' : '100cqh',
          transform: `translate(-50%, -50%) rotate(${rotate}deg)`,
          maskImage: mask,
          WebkitMaskImage: mask,
        }}
      >
        {/* The art, or the colour alone, under dark plum so everything reads. Keyed by who sits here, so a
            claim fills the colour up from the foot. A dead tile is grey and darker. */}
        <div
          key={seat.who ? JSON.stringify(seat.who) : 'nobody'}
          aria-hidden
          className={cn('art-grey absolute inset-0', seat.who && 'claim-fill', seat.out && 'grayscale')}
          style={{ backgroundColor: colour }}
        />
        {seat.art ? (
          <ArtImg
            src={seat.art}
            window="seat"
            className={cn('art-grey absolute inset-0 size-full object-cover', seat.out && 'grayscale')}
          />
        ) : null}
        <div aria-hidden className="absolute inset-0 bg-surface/70" />
        {seat.out ? <div aria-hidden className="absolute inset-0 bg-surface/45" /> : null}
        {low ? (
          <div aria-hidden data-low className="low-wash absolute inset-0">
            <div className="low-breath absolute inset-0" />
          </div>
        ) : null}
        {/* The edge: the player's colour, red under ten life, grey once dead. As a turn starts the orange
            light takes its place once. The opening's highest roll wears a violet line inside it. */}
        {highest && !counting ? (
          <TileLine
            line="highest"
            inset={3}
            width={2}
            hole={hole}
            colour="var(--color-accent-hi)"
            className="ring-in"
          />
        ) : null}
        <TileLine
          key={lit ? `turn-${turn}` : 'edge'}
          line={seat.out ? 'dead' : low ? 'low' : 'player'}
          width={3}
          hole={hole}
          colour={seat.out ? 'var(--color-line-strong)' : low ? 'var(--color-bad)' : colour}
          className={cn(lit && 'line-away')}
        />
        {lit ? (
          <TileLine
            key={`light-${turn}`}
            line="light"
            width={3}
            hole={hole}
            colour="var(--color-highlight)"
            glow
            className="turn-light"
          />
        ) : null}

        {/* The halves, as the player sees them: the left takes a life and the right gives one; a hold goes
            in tens. A click with no pointer behind it (Enter or Space) moves one. */}
        {playing && !watching
          ? ([-1, 1] as const).map((delta) => (
              <button
                key={delta}
                type="button"
                data-life
                aria-label={delta < 0 ? `Take one life away from ${seat.name}` : `Add one life for ${seat.name}`}
                onPointerDown={(e) => {
                  e.preventDefault()
                  onPress(index, e.pointerId, delta)
                }}
                onPointerUp={(e) => onPressEnd(e.pointerId)}
                onPointerLeave={(e) => onPressCancel(e.pointerId)}
                onPointerCancel={(e) => onPressCancel(e.pointerId)}
                onContextMenu={(e) => e.preventDefault()}
                onClick={(e) => {
                  if (keyClick(e.nativeEvent as PointerEvent)) onTap(index, delta)
                }}
                className={cn(
                  'absolute inset-y-0 w-1/2 touch-none select-none focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-accent',
                  delta < 0 ? 'left-0' : 'left-1/2',
                )}
              />
            ))
          : null}
        {dimmed ? <div aria-hidden className="pointer-events-none absolute inset-0 bg-ground/70" /> : null}

        {seat.out ? (
          // Dead: no life, no counters, nothing to tap but Revive, the name and the turn still to pass.
          <div
            className="dead-in pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
            style={{ gap: plan.compact ? 5 : 10, paddingTop: lowTile ? 36 : 30, paddingBottom: plan.bottom - 12 }}
          >
            {lowTile ? null : (
              <ManaGlyph
                name="deathtouch"
                className="text-ink-dim"
                style={{ height: Math.min(hole.h * 0.22, hole.w * 0.2), width: Math.min(hole.h * 0.22, hole.w * 0.2) }}
              />
            )}
            <span className="max-w-[calc(100%-24px)] truncate rounded-full bg-surface/75 px-2.5 py-0.5 text-xs tracking-[0.12em] uppercase">
              {lowTile ? (
                <ManaGlyph name="deathtouch" className="mr-1.5 inline-block size-3.5 align-[-2px] text-ink-dim" />
              ) : null}
              <span>Dead</span>
              {why ? <span className="tracking-normal text-ink-dim normal-case"> {`· ${why}`}</span> : null}
            </span>
            <span className="pointer-events-auto flex items-center gap-2">
              {watching ? null : (
                <button
                  type="button"
                  aria-label={`Bring ${seat.name} back in`}
                  onClick={() => onCounter((g) => setOut(g, index, false))}
                  className={cn(
                    'flex h-11 items-center gap-2 rounded-md border border-line-strong bg-surface/80 px-3.5 text-sm font-semibold hover:bg-raised',
                    FOCUS,
                  )}
                >
                  <HeartPulse className="size-4" aria-hidden />
                  <span>Revive</span>
                </button>
              )}
              {/* A small tile has no corner to spare beside Revive. */}
              {passing && hole.w < 420 ? passButton : null}
            </span>
          </div>
        ) : (
          <span
            className={cn(
              'pointer-events-none absolute inset-x-0 -translate-y-1/2 text-center font-life leading-none font-bold',
              // A 6 or 9 alone reads as the other from across the table.
              rotate !== 0 && needsUnderline(shown) && 'underline decoration-[0.06em] underline-offset-[0.08em]',
            )}
            style={{ top: plan.life.y, fontSize: plan.life.font }}
          >
            {highest ? (
              <span className="absolute inset-x-0 top-full font-sans text-2xs font-medium tracking-widest text-accent-hi uppercase">
                Highest
              </span>
            ) : null}
            {roll !== null ? (
              rollShown
            ) : waiting ? null : (
              <span
                key={tick?.n ?? 0}
                className={cn(tick?.dir === 'up' && 'life-tick-up', tick?.dir === 'down' && 'life-tick-down')}
              >
                {seat.life}
              </span>
            )}
          </span>
        )}
        {seat.out && passing && hole.w >= 420 ? (
          <div
            className="absolute flex"
            style={{ left: plan.rows.at(-1)!.box.x, width: plan.rows.at(-1)!.box.w, top: plan.rows.at(-1)!.box.y }}
          >
            {passButton}
          </div>
        ) : null}

        {/* The name: the way into the player's window. */}
        <div
          className={cn(
            'pointer-events-none absolute z-10 flex',
            plan.name.align === 'center' && 'justify-center',
            plan.name.align === 'right' && 'justify-end',
          )}
          style={{ left: plan.name.box.x, top: plan.name.box.y, width: plan.name.box.w, height: plan.name.box.h }}
        >
          <button
            type="button"
            data-panel-keep
            aria-label={`Player settings for ${seat.name}`}
            aria-expanded={openPanel === 'profile'}
            onClick={() => onOpenPanel(index, 'profile')}
            className={cn(
              'pointer-events-auto flex h-full max-w-full min-w-0 items-center gap-1.5 rounded-full bg-surface/72 pr-2.25 pl-2.75 font-semibold hover:bg-surface',
              plan.compact ? 'text-sm' : 'text-base',
              seat.out && 'text-ink-dim',
              HIT_TALL,
              FOCUS,
            )}
          >
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: seat.out ? 'var(--color-ink-faint)' : colour }}
            />
            <span className="truncate">{seat.name}</span>
            {monarch ? (
              <>
                <Crown className="size-3.25 shrink-0 text-star" aria-hidden />
                <span className="sr-only">Monarch</span>
              </>
            ) : null}
            {initiative ? (
              <>
                <ManaGlyph name="initiative" className="size-3.25 text-accent-hi" />
                <span className="sr-only">Initiative</span>
              </>
            ) : null}
            {/* Beside a marker in a narrow stretch, the name needs the room more than the arrow does. */}
            {watching || ((monarch || initiative) && plan.name.box.w < 120) ? null : (
              <ChevronDown className="size-3.5 shrink-0" aria-hidden />
            )}
          </button>
        </div>

        {/* The running change, and on a roomy tile where it started. */}
        {playing && roll === null && changePhase !== 'closed' && trail.change !== 0 ? (
          <div
            className={cn(
              'pointer-events-none absolute z-10 flex',
              plan.change.align === 'center' && 'justify-center',
              plan.change.align === 'right' && 'justify-end',
            )}
            style={{ top: plan.change.top, left: plan.change.inset, right: plan.change.inset }}
          >
            <span
              className={cn(
                'rounded-full bg-surface/70 px-2.25 py-px font-semibold whitespace-nowrap text-highlight',
                plan.compact ? 'text-sm' : 'text-base',
                changePhase === 'closing' ? 'change-out' : 'change-in',
              )}
            >
              {trail.change > 0 ? `+${trail.change}` : `−${-trail.change}`}
              {plan.change.align === 'center' ? (
                <span className="text-xs font-normal text-ink-faint"> from {trail.from}</span>
              ) : null}
            </span>
          </div>
        ) : null}

        {plan.declare && !isOpen ? (
          <button
            type="button"
            aria-label={`Declare ${seat.name} dead`}
            onClick={() => onCounter((g) => declareDeath(g, index))}
            className={cn(
              'absolute z-10 flex items-center justify-center gap-2 rounded-md border border-bad bg-surface/85 text-sm font-semibold whitespace-nowrap hover:bg-raised',
              HIT_TALL,
              FOCUS,
            )}
            style={{ left: plan.declare.x, top: plan.declare.y, width: plan.declare.w, height: plan.declare.h }}
          >
            {plan.declare.w >= 124 ? <ManaGlyph name="deathtouch" className="size-4" /> : null}
            <span>Declare death</span>
          </button>
        ) : null}

        {/* The foot: the counters, then +N, Pass turn and the d20. An opened counter stands there alone. */}
        {seat.out ? null : open ? (
          <div
            ref={openRef}
            role="group"
            aria-label={`${nameOf(open)} for ${seat.name}`}
            className="badge-in absolute z-10 flex items-center justify-between rounded-full border-2 border-ink bg-surface shadow-overlay select-none"
            style={{ left: plan.open.x, top: plan.open.y, width: plan.open.w, height: plan.open.h }}
          >
            {plan.compact ? null : (
              <span className="pointer-events-none absolute bottom-full left-1/2 mb-1 -translate-x-1/2 rounded-full bg-surface/85 px-2 text-2xs whitespace-nowrap text-ink-dim">
                {nameOf(open)}
              </span>
            )}
            {([-1, 1] as const).map((delta) => (
              <button
                key={delta}
                type="button"
                aria-label={
                  delta < 0
                    ? `Take one ${nameOf(open)} away from ${seat.name}`
                    : `Add one ${nameOf(open)} for ${seat.name}`
                }
                disabled={delta < 0 && selValue(seat, open) === 0}
                onClick={() => step(open, delta)}
                className={cn(
                  '-my-0.5 grid size-11 shrink-0 touch-manipulation place-items-center rounded-full active:bg-accent/25 disabled:opacity-40',
                  delta < 0 ? '-ml-0.5' : 'order-last -mr-0.5',
                  FOCUS,
                )}
              >
                {delta < 0 ? <Minus className="size-4.5" aria-hidden /> : <Plus className="size-4.5" aria-hidden />}
              </button>
            ))}
            <span className="flex items-center gap-1.5 font-life text-2xl leading-none font-bold">
              <SelGlyph seats={seats} sel={open} palette={palette} size="1.25rem" />
              <span key={selValue(seat, open)} className="badge-pop">
                {selValue(seat, open)}
              </span>
            </span>
          </div>
        ) : (
          <>
            {plan.rows.map((row, r) => (
              <div
                key={r}
                className="pointer-events-none absolute z-10 flex items-center gap-1.5 *:pointer-events-auto"
                style={{ left: row.box.x, top: row.box.y, width: row.box.w, height: row.box.h }}
              >
                {badges.slice(row.from, row.to).map((sel) => (
                  <CounterChip
                    key={selKey(sel)}
                    label={`${nameOf(sel)} for ${seat.name}, ${selValue(seat, sel)}`}
                    seats={seats}
                    sel={sel}
                    value={selValue(seat, sel)}
                    palette={palette}
                    height={plan.rowH}
                    compact={plan.compact}
                    onOpen={() => setOpened({ key: selKey(sel), taps: 0 })}
                  />
                ))}
                {r === plan.rows.length - 1 ? (
                  <>
                    {plan.hidden > 0 ? (
                      <button
                        type="button"
                        data-panel-keep
                        aria-label={`Show the other ${plan.hidden} counters for ${seat.name}`}
                        onClick={() => onOpenPanel(index, 'counters')}
                        className={cn(
                          'w-10 shrink-0 rounded-full border border-line-strong bg-raised text-sm font-semibold',
                          HIT_TALL,
                          FOCUS,
                        )}
                        style={{ height: plan.rowH }}
                      >
                        +{plan.hidden}
                      </button>
                    ) : null}
                    {passing && plan.passRow === null ? passButton : null}
                    {watching ? null : (
                      <button
                        type="button"
                        data-panel-keep
                        aria-label={`Counters for ${seat.name}`}
                        aria-expanded={openPanel === 'counters'}
                        onClick={() => onOpenPanel(index, 'counters')}
                        className={cn(
                          'grid shrink-0 place-items-center rounded-full border border-dashed border-ink-faint bg-surface/88 hover:bg-raised',
                          (!passing || plan.passRow !== null) && 'ml-auto',
                          HIT,
                          FOCUS,
                        )}
                        style={{ width: plan.rowH, height: plan.rowH }}
                      >
                        <ManaGlyph name="d20" className="size-5" />
                      </button>
                    )}
                  </>
                ) : null}
              </div>
            ))}
            {plan.passRow ? (
              <div
                className="absolute z-10 flex"
                style={{ left: plan.passRow.x, top: plan.passRow.y, width: plan.passRow.w, height: plan.passRow.h }}
              >
                {passButton}
              </div>
            ) : null}
          </>
        )}
      </div>
      {shownPanel === 'profile' ? (
        <PlayerWindow {...windowProps} monarch={monarch} initiative={initiative} />
      ) : shownPanel === 'counters' ? (
        <CounterWindow {...windowProps} palette={palette} format={format} unseen={unseen} />
      ) : null}
    </>
  )

  /** What a counter is called on this tile. */
  function nameOf(sel: TileSel): string {
    return sel.kind === 'damage' ? damageName(seats, sel.from, sel.commander) : selName(seat, seats, sel)
  }
}

/** One counter on the foot. Commander damage is a disc in the dealing player's colour, at 0 a small dot
 * in a dark ring, so it reads even over art of its own colour; every other counter is its glyph and its
 * number on a dark chip. A tap opens it and never changes the count. */
function CounterChip({
  label,
  seats,
  sel,
  value,
  palette,
  height,
  compact,
  onOpen,
}: {
  label: string
  seats: Seat[]
  sel: TileSel
  value: number
  palette: string[]
  height: number
  compact: boolean
  onOpen: () => void
}) {
  const width = chipWidth(sel, value, compact)
  if (sel.kind === 'damage') {
    const backgroundColor = palette[sel.from] ?? colourHex(seats[sel.from]?.colour ?? 'slate')
    return (
      <button
        type="button"
        aria-label={label}
        onClick={onOpen}
        className={cn('grid shrink-0 place-items-center rounded-full', HIT, FOCUS)}
        style={{ width, height: width }}
      >
        {/* Over its neighbours' wider places to tap, so a tap on a disc is always its own. */}
        {value === 0 ? (
          <span className="relative z-1 size-3 rounded-full ring-3 ring-surface/85" style={{ backgroundColor }} />
        ) : (
          <span
            className="badge-in relative z-1 grid size-full place-items-center rounded-full text-xs font-semibold ring-2 ring-surface/60"
            style={{ backgroundColor }}
          >
            {value}
          </span>
        )}
      </button>
    )
  }
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onOpen}
      className={cn(
        'badge-in flex shrink-0 items-center justify-center gap-1.25 rounded-full border border-line-strong bg-surface/80 text-base font-semibold',
        HIT_TALL,
        FOCUS,
      )}
      style={{ width, height }}
    >
      <SelGlyph seats={seats} sel={sel} palette={palette} size="1.125rem" />
      {value}
    </button>
  )
}

/** One line along a tile's edge, `inset` px in, that follows the curve of the hole the middle button sits
 * in. What falls in the hole or off the tile is cut by the tile itself. */
/** A tile's four corner radii, `inset` px in from its edge: the screen's curve where the tile follows it,
 * else the card radius. */
function cornerRadii(corners: Hole['corners'], inset: number) {
  return [0, 1, 2, 3]
    .map((i) => {
      const c = corners?.[i]
      return `max(3px, calc(${c == null ? 'var(--radius-card)' : `${c}px`} - ${inset}px))`
    })
    .join(' ')
}

function TileLine({
  line,
  inset = 0,
  width,
  hole,
  colour,
  glow = false,
  className,
}: {
  line: 'player' | 'low' | 'dead' | 'highest' | 'light'
  inset?: number
  width: number
  hole: Hole
  colour: string
  /** The line shines softly into the tile. */
  glow?: boolean
  className?: string
}) {
  const r = hole.r + inset + width
  return (
    <div
      aria-hidden
      data-line={line}
      className={cn('pointer-events-none absolute inset-0', className)}
      style={{ color: colour }}
    >
      <div
        className={cn('absolute border-current', glow && 'line-glow-in')}
        style={{ inset, borderWidth: width, borderRadius: cornerRadii(hole.corners, inset) }}
      />
      <div
        className={cn('absolute rounded-full border-current', glow && 'line-glow-out')}
        style={{ left: hole.x - r, top: hole.y - r, width: 2 * r, height: 2 * r, borderWidth: width }}
      />
    </div>
  )
}
