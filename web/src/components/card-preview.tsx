import { useState } from 'react'
import { createPortal } from 'react-dom'

import type { CardView } from '@/lib/decks'
import { useOpenCard } from '@/lib/open-card'

/** Preview width in pixels; a card is 63 by 88. */
const WIDTH = 320
const HEIGHT = Math.round((WIDTH * 88) / 63)
const GAP = 16

/** The look of a link in running text (orange, a thin underline, the library glyph
 * raised after the name); `className` replaces it, glyph and all, where a place needs its own. */
const DEFAULT = 'font-medium text-highlight underline decoration-highlight/40 decoration-1 underline-offset-4'

/** Mana's library symbol by Andrew Gioia (SIL OFL 1.1), via mtgkit.dev; the symbol is © Wizards of the Coast. */
function LibraryGlyph({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 594 1024"
      aria-hidden
      className={`ml-0.5 inline-block h-[0.7em] w-auto fill-ink align-super ${className}`}
    >
      <path d="M530 90c35 0 64 28 64 64v680c-1 36-24 57-57 64V232c0-62-51-112-113-112H115q19-29 55-30zM64 168c-35 0-64 29-64 64v681c0 35 29 64 64 64h360c36 0 65-29 65-64V232c0-35-29-64-65-64z" />
    </svg>
  )
}

/** A card's name while its card is looked up: the stars' orange light passes through it. It takes the room
 * the link will take, its glyph's too, so no line moves when the link comes. */
export function CardWait({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-block text-left font-medium">
      <span className="name-wait">{children}</span>
      <LibraryGlyph className="invisible" />
    </span>
  )
}

/** Where the preview goes: beside the pointer, flipped and clamped to stay on screen. */
function place(x: number, y: number) {
  const left = x + GAP + WIDTH > window.innerWidth ? x - GAP - WIDTH : x + GAP
  const top = Math.min(Math.max(8, y - HEIGHT / 2), window.innerHeight - HEIGHT - 8)
  return { left: Math.max(8, left), top: Math.max(8, top) }
}

/** A card's name as a link: shows the card beside the pointer while hovered, opens its dialog on a
 * click or a tap. Inline-friendly; the text shown defaults to the card's name. */
export function CardLink({
  card,
  className,
  children,
  onOpen,
}: {
  card: CardView
  className?: string
  children?: React.ReactNode
  /** Replaces opening the card through `useOpenCard`, when a caller needs its own action. */
  onOpen?: () => void
}) {
  const { open } = useOpenCard()
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  return (
    <>
      {/* Only the text itself shows the card, not the space around it. */}
      <button
        type="button"
        className={`cursor-pointer text-left ${className ?? DEFAULT}`}
        onPointerMove={(e) => e.pointerType === 'mouse' && setAt({ x: e.clientX, y: e.clientY })}
        onPointerLeave={() => setAt(null)}
        onClick={() => {
          setAt(null)
          if (onOpen) onOpen()
          else open(card.id)
        }}
      >
        {children ?? card.name}
        {className === undefined ? <LibraryGlyph /> : null}
      </button>
      {at && card.image
        ? createPortal(
            <img
              src={card.image}
              alt=""
              width={WIDTH}
              height={HEIGHT}
              className="pointer-events-none fixed z-50 rounded-[4.75%/3.5%] border border-line-strong shadow-overlay"
              style={place(at.x, at.y)}
            />,
            document.body,
          )
        : null}
    </>
  )
}
