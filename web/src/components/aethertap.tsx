import { useEffect, useState } from 'react'

import { C, S, at, f, starPath } from '@/lib/mark'
import { cn } from '@/lib/utils'

/** Wizards of the Coast's Fan Content Policy asks every fan work to carry this, word for word. */
export const FAN_CONTENT =
  'Aethertap is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.'

/** What a printed sheet is for, said where one is exported and at the foot of every page. */
export const PRINT_USE = 'personal playtesting only. Not for sale or sanctioned tournaments.'

/** The mark in full colour, the kit's own for the look the page wears: never under 24 px (the brand guide). */
export function Logo({ className }: { className?: string }) {
  return (
    <>
      <img src="/svg/aethertap-mark-dark.svg" alt="" className={cn('hidden dark:block', className)} />
      <img src="/svg/aethertap-mark-light.svg" alt="" className={cn('dark:hidden', className)} />
    </>
  )
}

/** The wordmark as live text, the way the lockups set it: Geist Bold, "aether" in ink, "tap" in
 * violet. Size it with a text class on the parent. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn('font-bold tracking-[-0.03em]', className)}>
      <span className="text-ink">aether</span>
      <span className="text-accent">tap</span>
    </span>
  )
}

/**
 * The mark in one colour, `currentColor`, standing in wherever data is missing: ring, stars and
 * dots, and the tapped card with its rune cut out of it.
 */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 256 256" fill="currentColor" aria-hidden className={className}>
      <g transform="translate(128 128) scale(0.9051) translate(-128 -128)">
        <path d="M239 128A111 111 0 1 1 17 128A111 111 0 1 1 239 128Z M227 128A99 99 0 1 0 29 128A99 99 0 1 0 227 128Z" />
        <path d="M265 128A39.67 39.67 0 0 0 232 161A39.67 39.67 0 0 0 199 128A39.67 39.67 0 0 0 232 95A39.67 39.67 0 0 0 265 128Z M128 265A39.67 39.67 0 0 0 95 232A39.67 39.67 0 0 0 128 199A39.67 39.67 0 0 0 161 232A39.67 39.67 0 0 0 128 265Z M-9 128A39.67 39.67 0 0 0 24 95A39.67 39.67 0 0 0 57 128A39.67 39.67 0 0 0 24 161A39.67 39.67 0 0 0 -9 128Z M128 -9A39.67 39.67 0 0 0 161 24A39.67 39.67 0 0 0 128 57A39.67 39.67 0 0 0 95 24A39.67 39.67 0 0 0 128 -9Z" />
        <path d="M215.25 202.25A13 13 0 1 1 189.25 202.25A13 13 0 1 1 215.25 202.25Z M66.75 202.25A13 13 0 1 1 40.75 202.25A13 13 0 1 1 66.75 202.25Z M66.75 53.75A13 13 0 1 1 40.75 53.75A13 13 0 1 1 66.75 53.75Z M215.25 53.75A13 13 0 1 1 189.25 53.75A13 13 0 1 1 215.25 53.75Z" />
        <path
          fillRule="evenodd"
          transform="translate(128 128) scale(0.76) translate(-128 -128)"
          d="M73 79H183A13 13 0 0 1 196 92V164A13 13 0 0 1 183 177H73A13 13 0 0 1 60 164V92A13 13 0 0 1 73 79Z M154 128A31.25 31.25 0 0 0 128 154A31.25 31.25 0 0 0 102 128A31.25 31.25 0 0 0 128 102A31.25 31.25 0 0 0 154 128Z"
        />
      </g>
    </svg>
  )
}

/*
 * The mark built from the kit's geometry, so each part can move on its own: the
 * ring, the four stars (north, east, south, west, the order they light up), the four dots and the
 * tapped card with its rune cut out. Same shapes as the kit's SVG.
 */
const CARD = (() => {
  const w = 136 * 0.76 * S
  const h = 98 * 0.76 * S
  const r = 13 * 0.76 * S
  const x = C - w / 2
  const y = C - h / 2
  return (
    `M${f(x + r)} ${f(y)}H${f(x + w - r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + w)} ${f(y + r)}V${f(y + h - r)}` +
    `A${f(r)} ${f(r)} 0 0 1 ${f(x + w - r)} ${f(y + h)}H${f(x + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x)} ${f(y + h - r)}` +
    `V${f(y + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + r)} ${f(y)}Z ` +
    starPath(C, C, 26 * 0.76 * S)
  )
})()
const STARS = [-90, 0, 90, 180].map((a) => {
  const [x, y] = at(104 * S, a)
  return { d: starPath(x, y, 33 * S, a), fx: f(C - x), fy: f(C - y) }
})
const DOTS = [-45, 45, 135, 225].map((a) => at(105 * S, a))

/** The mark with its parts apart. `motion` names the CSS motion it plays: `loader` loops the Tap
 * loader, `reveal` plays the first sign-in once. */
export function MotionMark({ motion, className }: { motion: 'loader' | 'reveal'; className?: string }) {
  return (
    <svg viewBox="0 0 256 256" aria-hidden className={cn('motion-mark', `mark-${motion}`, className)}>
      <circle className="ring" cx="128" cy="128" r={f(105 * S)} fill="none" stroke="#7587A6" strokeWidth={f(12 * S)} />
      {STARS.map((s, i) => (
        <g
          key={i}
          className="star"
          style={{ '--i': i, '--fx': `${s.fx}px`, '--fy': `${s.fy}px` } as React.CSSProperties}
        >
          <path d={s.d} />
        </g>
      ))}
      {DOTS.map(([x, y], i) => (
        <circle key={i} className="dot" style={{ '--i': i } as React.CSSProperties} cx={f(x)} cy={f(y)} r={f(13 * S)} />
      ))}
      <g className="card">
        <path fill="#8779E2" fillRule="evenodd" d={CARD} />
      </g>
    </svg>
  )
}

/** The mark on the live table's middle button: the ring, the stars and the card, upright until `tapped`
 * lays it on its side, as the kit has it. */
export function HubMark({ tapped, className }: { tapped: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 256 256" aria-hidden className={className}>
      <circle cx="128" cy="128" r={f(105 * S)} fill="none" stroke="#7587A6" strokeWidth={f(12 * S)} />
      {STARS.map((s, i) => (
        <path key={i} fill="#ECF5FF" d={s.d} />
      ))}
      <path className="hub-card" data-tapped={tapped || undefined} fill="#8779E2" fillRule="evenodd" d={CARD} />
    </svg>
  )
}

/** The Tap loader, for waits of 24 px and more: the card taps right and back while the stars glow
 * orange in turn. */
export function Loader({ className }: { className?: string }) {
  return (
    <span role="status" aria-label="Loading" className={cn('inline-block', className)}>
      <MotionMark motion="loader" className="size-full" />
    </span>
  )
}

/** A wait for a page or a panel: the Tap loader, large, in the middle of what is
 * loading, over the words for what it waits for. The words slide in as the name does in Reveal, then
 * the stars' orange light passes through them letter by letter, once in each tap of the card. */
export function Loading({
  label,
  size = 'page',
  className,
  children,
}: {
  label: string
  /** `page` fills the space under a page's title, `panel` sits in a window or a box. */
  size?: 'page' | 'panel'
  className?: string
  /** A line under the words, such as the card being worked on. */
  children?: React.ReactNode
}) {
  return (
    <div
      role="status"
      aria-label={label}
      className={cn(
        'loading-in flex w-full flex-col items-center justify-center text-center',
        size === 'page' ? 'min-h-[calc(100svh-9rem)] gap-5 max-md:min-h-[60svh]' : 'min-h-44 gap-3 py-6',
        className,
      )}
    >
      <MotionMark motion="loader" className={size === 'page' ? 'size-32' : 'size-20'} />
      <span aria-hidden className={cn('loading-words text-ink-dim', size === 'page' ? 'text-lg' : 'text-sm')}>
        {[...label].map((letter, i) => (
          <span key={i} style={{ '--i': i } as React.CSSProperties}>
            {letter}
          </span>
        ))}
      </span>
      {children}
    </div>
  )
}

/** The small loader, for waits under 24 px where the ring and stars cannot be read: the card alone
 * taps right and back, in the colour of the text around it. */
export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      role="status"
      aria-label="Loading"
      viewBox="0 0 24 24"
      fill="currentColor"
      className={cn('small-loader', className)}
    >
      <rect x="3" y="6.5" width="18" height="11" rx="2.4" />
    </svg>
  )
}

/** The tap icon: a small card that taps right when its control is chosen (`aria-pressed`). */
export function TapIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn('tap-icon', className)}>
      <rect x="3" y="6.5" width="18" height="11" rx="2.4" />
    </svg>
  )
}

/** How long Reveal plays before the app shows: the name is in at 2.15 s, the screen fades out
 * from 2.4 s for 0.4 s (motion.css). */
const REVEAL_MS = 2800

/** Reveal, the first sign-in of a session: the card taps right, the ring blooms, the stars fly out
 * and glow in turn, the name slides in. A click or any key skips it. */
export function Reveal({ onDone }: { onDone: () => void }) {
  useEffect(() => {
    const timer = setTimeout(onDone, REVEAL_MS)
    window.addEventListener('keydown', onDone)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', onDone)
    }
  }, [onDone])
  return (
    <div
      aria-hidden
      onClick={onDone}
      className="reveal-screen fixed inset-0 z-50 grid cursor-pointer place-items-center bg-ground"
    >
      <div className="flex items-center gap-4">
        <MotionMark motion="reveal" className="size-20 md:size-28" />
        <Wordmark className="reveal-word text-4xl md:text-6xl" />
      </div>
    </div>
  )
}

/** A number that rolls up or down the way it changed (Tick bar, life totals). */
export function Roll({ value }: { value: number }) {
  const [prev, setPrev] = useState(value)
  const [way, setWay] = useState<'roll-up' | 'roll-down' | undefined>()
  if (value !== prev) {
    setPrev(value)
    setWay(value > prev ? 'roll-up' : 'roll-down')
  }
  return (
    <span key={value} className={way}>
      {value}
    </span>
  )
}

/** A number counted up from 0 when it arrives (Compare's summary), 0.6 s. Reduced motion shows it at once. */
export function CountUp({ to }: { to: number }) {
  const [shown, setShown] = useState(0)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const frame = requestAnimationFrame(() => setShown(to))
      return () => cancelAnimationFrame(frame)
    }
    const start = performance.now()
    let frame = 0
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 600)
      setShown(Math.round(to * (1 - (1 - t) ** 3)))
      if (t < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [to])
  return <span className="tabular-nums">{shown}</span>
}
